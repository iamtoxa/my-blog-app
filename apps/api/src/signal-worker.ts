import type { Database } from 'bun:sqlite'
import { connect, signalConfig, SignalFailure, transport, type SignalConfig, type SignalIO } from './signal-transport'

const backoff = [5, 15, 30, 60, 120, 300]
const maxAttempts = backoff.length + 1
const ready = `state IN ('pending','retry','sending') AND nextAttemptAt<=?`
const queued = `EXISTS (SELECT 1 FROM assistant_requests r WHERE r.id=assistant_signals.requestId AND r.status='queued')`
type Channel = { repoId: number | null; lease: string; leaseExpiresAt: number }
type Batch = { wakeId: string; attemptCount: number; uncertain: number }
type Job = Channel & { batch: Batch | null }

function claim(db: Database, now: number, probe: boolean): Job | null {
  if (!probe && !db.query(`SELECT 1 FROM assistant_signals WHERE ${ready} LIMIT 1`).get(now)) return null
  return db.transaction(() => {
    // A channel lease survives cancellation of every member of an in-flight batch.
    const channel = db.query<Channel, [string, number, number, number]>(`UPDATE assistant_signal_channel
      SET lease=?,leaseExpiresAt=? WHERE id=1 AND leaseExpiresAt<=? AND blockedUntil<=?
      RETURNING repoId,lease,leaseExpiresAt`).get(crypto.randomUUID(), now + 60_000, now, now)
    if (!channel) return null
    db.query(`UPDATE assistant_signals SET state='superseded',lease=NULL,leaseExpiresAt=NULL,safeErrorCode=NULL
      WHERE ${ready} AND NOT ${queued}`).run(now)
    db.query(`UPDATE assistant_signals SET state='dead',lease=NULL,leaseExpiresAt=NULL,safeErrorCode='attempt_limit'
      WHERE ${ready} AND (attemptCount>? OR (attemptCount=? AND uncertain=0))`).run(now, maxAttempts, maxAttempts)
    db.query('DELETE FROM assistant_signal_posts WHERE postedAt<=?').run(now - 60_000)
    const full = db.query('SELECT 1 FROM assistant_signal_posts LIMIT 1 OFFSET 9').get()
    const first = !full && db.query<{ id: string; wakeId: string | null }, [number]>(
      `SELECT id,wakeId FROM assistant_signals WHERE ${ready} ORDER BY nextAttemptAt,rowid LIMIT 1`).get(now)
    if (!first) {
      if (probe) return { ...channel, batch: null }
      db.run('UPDATE assistant_signal_channel SET lease=NULL,leaseExpiresAt=0 WHERE id=1')
      return null
    }
    // New rows share one wake. Never attach a new request to a possibly already posted UUID.
    const batch = db.query<Batch, [string, string, number, number, number, string | null]>(`UPDATE assistant_signals
      SET state='sending',wakeId=?,lease=?,leaseExpiresAt=?,nextAttemptAt=?,attemptCount=attemptCount+1
      WHERE ${ready} AND wakeId IS ? RETURNING wakeId,attemptCount,uncertain`)
      .get(first.wakeId ?? first.id, channel.lease, channel.leaseExpiresAt, channel.leaseExpiresAt, now, first.wakeId)
    return { ...channel, batch }
  }).immediate()
}

function owns(db: Database, job: Job, now: number) {
  return !!db.query('SELECT 1 FROM assistant_signal_channel WHERE id=1 AND lease=? AND leaseExpiresAt>?')
    .get(job.lease, now)
}

// Persist the ambiguity and the rolling-window slot *before* handing the POST to the network.
function reserve(db: Database, job: Job, now: number) {
  return db.transaction(() => {
    if (!owns(db, job, now)) return false
    const live = db.query(`UPDATE assistant_signals SET uncertain=1 WHERE lease=? AND ${queued}`).run(job.lease)
    if (!live.changes) return false
    db.query('INSERT INTO assistant_signal_posts(postedAt) VALUES(?)').run(now)
    return true
  }).immediate()
}

function finish(db: Database, job: Job, now: number, comment: number | null, error: SignalFailure | null, blockedUntil: number) {
  db.transaction(() => {
    if (!owns(db, job, now)) return
    const acceptedAt = comment ? new Date(now).toISOString() : null
    const code = error?.code ?? null
    db.query(`UPDATE assistant_signal_channel SET lease=NULL,leaseExpiresAt=0,blockedUntil=?,
      degradedReason=?,lastAcceptedAt=coalesce(?,lastAcceptedAt) WHERE id=1`).run(blockedUntil, code, acceptedAt)
    if (!job.batch) return
    // Leave one read-only reconciliation pass for a lost response on the last allowed POST.
    const delay = job.batch.attemptCount === maxAttempts && job.batch.uncertain ? 30 : backoff[job.batch.attemptCount - 1]
    const retry = error?.retry && delay !== undefined
    const next = retry ? Math.max(blockedUntil, now + delay * 1000 + Math.floor(Math.random() * 1000)) : now
    const state = comment ? 'accepted' : retry ? 'retry' : 'dead'
    db.query(`UPDATE assistant_signals SET state='superseded',lease=NULL,leaseExpiresAt=NULL,safeErrorCode=NULL
      WHERE lease=? AND NOT ${queued}`).run(job.lease)
    db.query(`UPDATE assistant_signals SET state=?,nextAttemptAt=?,lease=NULL,leaseExpiresAt=NULL,
      commentId=?,acceptedAt=?,safeErrorCode=? WHERE lease=?`).run(state, next, comment, acceptedAt, code, job.lease)
  }).immediate()
}

type ReadConfig = () => SignalConfig | null
export async function runSignalOnce(db: Database, readConfig: ReadConfig, io: SignalIO, clock = Date.now,
  probe = false, stop = new AbortController().signal) {
  const config = readConfig()
  if (!config || stop.aborted || db.inTransaction) return false
  const job = claim(db, clock(), probe)
  if (!job) return false
  let api: Awaited<ReturnType<typeof connect>> | undefined
  let comment: number | null = null
  let error: SignalFailure | null = null
  try {
    api = await connect(config, io, clock, stop)
    const { repoId, count } = await api.verify(job.repoId)
    if (stop.aborted || !db.query(`UPDATE assistant_signal_channel SET repoId=?
      WHERE id=1 AND lease=? AND leaseExpiresAt>? AND (repoId IS NULL OR repoId=?)`)
      .run(repoId, job.lease, clock(), repoId).changes) return true
    const batch = job.batch
    if (batch?.uncertain) {
      comment = await api.find(batch.wakeId, count)
      if (!comment && batch.attemptCount > maxAttempts) throw new SignalFailure('attempt_limit')
      if (!comment) await api.verify(repoId)
    }
    if (batch && !comment && !stop.aborted) {
      if (api.blockedUntil > clock()) throw new SignalFailure('rate_limited', true, api.blockedUntil)
      const current = readConfig()
      if (!current || current.token !== config.token || current.pr !== config.pr || current.version !== config.version ||
        current.timeout !== config.timeout) throw new SignalFailure('config_changed', true)
      if (reserve(db, job, clock())) {
        batch.uncertain = 1
        comment = await api.post(batch.wakeId)
      }
    }
  } catch (cause) {
    error = cause instanceof SignalFailure ? cause : new SignalFailure('network', true)
  }
  if (!stop.aborted) finish(db, job, clock(), comment, error, Math.max(api?.blockedUntil ?? 0, error?.blockedUntil ?? 0))
  return true
}

const workers = new WeakMap<Database, () => void>()
export function wakeSignals(db: Database): void {
  workers.get(db)?.()
}

export function startSignalWorker(db: Database): () => void {
  return scheduleSignals(db, signalConfig, transport)
}

export function scheduleSignals(db: Database, readConfig: ReadConfig, io: SignalIO): () => void {
  if (!readConfig() || workers.has(db)) return () => {}
  const controller = new AbortController()
  let timer: ReturnType<typeof setTimeout>
  let running = false
  let requested = false
  let probe = true
  async function tick() {
    running = true
    requested = false
    try {
      await runSignalOnce(db, readConfig, io, Date.now, probe, controller.signal)
      probe = false
    } catch {
      // A failed finish is reclaimed through the persisted lease. Never print provider exceptions.
      if (!controller.signal.aborted) console.warn('Signal worker: временная ошибка очереди')
    } finally {
      running = false
      if (!controller.signal.aborted) timer = setTimeout(tick, requested ? 0 : 2000)
    }
  }
  workers.set(db, () => {
    if (requested) return
    requested = true
    if (!running) { clearTimeout(timer); timer = setTimeout(tick, 0) }
  })
  timer = setTimeout(tick, 0)
  return () => {
    if (controller.signal.aborted) return
    controller.abort()
    clearTimeout(timer)
    workers.delete(db)
  }
}
