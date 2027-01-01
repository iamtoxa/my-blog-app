import type { Database } from 'bun:sqlite'
import { allowed, preview, settings, type Notice } from './push-policy'
import { revoke } from './push-queue'
import { sendPush, transport, vapid, type Transport, type Vapid } from './push-transport'

const limit = 5
const ready = `state IN ('queued','sending','retry_wait') AND nextAttemptAt<=?`
type Delivery = {
  id: number; subscriptionId: string; eventId: string | null; expiresAt: number; attempts: number; lease: string
}

// A sending row becomes eligible again at its lease deadline. The token fences late responses.
function claim(db: Database, now: number) {
  if (!db.query(`SELECT 1 FROM push_outbox WHERE ${ready} LIMIT 1`).get(now)) return null
  return db.transaction(() => {
    if (!db.query('UPDATE push_settings SET nextSendAt=? WHERE id=1 AND nextSendAt<=?').run(now + 1000, now).changes) return null
    db.query(`UPDATE push_outbox SET state='skipped',lease=NULL,lastError='expired',updatedAt=?
      WHERE ${ready} AND expiresAt<=?`).run(now, now, now)
    db.query(`UPDATE push_outbox SET state='permanent_failed',lease=NULL,lastError='attempt_limit',updatedAt=?
      WHERE ${ready} AND attempts>=?`).run(now, now, limit)
    return db.query<Delivery, [string, number, number, number]>(`UPDATE push_outbox SET state='sending',
      attempts=attempts+1,lease=?,nextAttemptAt=?,updatedAt=? WHERE id=(SELECT id FROM push_outbox
      WHERE ${ready} ORDER BY nextAttemptAt,id LIMIT 1) RETURNING id,subscriptionId,eventId,expiresAt,attempts,lease`)
      .get(crypto.randomUUID(), now + 60_000, now, now)
  }).immediate()
}

type StoredNotice = Notice & { summary: string | null }
function prepare(db: Database, job: Delivery, event: StoredNotice | null, now: number) {
  const ttl = Math.floor((job.expiresAt - now) / 1000)
  if (ttl < 1 || !db.query(`SELECT 1 FROM push_outbox o JOIN push_subscriptions s ON s.id=o.subscriptionId
    WHERE o.id=? AND o.lease=? AND o.nextAttemptAt>? AND s.active=1`).get(job.id, job.lease, now)) return null
  const prefs = settings(db)
  // DNS may have taken several seconds; check preferences and local time again before sending.
  if (event && !allowed(db, prefs, event, now)) return null
  const { badge } = db.query<{ badge: number }, []>('SELECT count(*) AS badge FROM assistant_events WHERE readAt IS NULL').get()!
  return { payload: preview(event, prefs.detailed, badge), ttl, topic: job.eventId?.replaceAll('-', '') }
}

type Result = Awaited<ReturnType<typeof sendPush>>
function finish(db: Database, job: Delivery, result: Result, now: number) {
  const accepted = typeof result === 'number' && result >= 200 && result < 300
  const transient = result === 'network' || result === 408 || result === 429 ||
    (typeof result === 'number' && result >= 500 && result < 600)
  const next = now + Math.min(300_000, 15_000 * 2 ** (job.attempts - 1))
  const retry = transient && job.attempts < limit && next < job.expiresAt
  const state = accepted ? 'accepted' : result === 'skipped' ? 'skipped' : retry ? 'retry_wait' : 'permanent_failed'
  const error = accepted || result === 'skipped' ? null : typeof result === 'number' ? `http_${result}` : result
  db.transaction(() => {
    const saved = db.query(`UPDATE push_outbox SET state=?,lastError=?,updatedAt=?,nextAttemptAt=?,lease=NULL
      WHERE id=? AND lease=?`).run(state, error, now, retry ? next : now, job.id, job.lease)
    if (!saved.changes || typeof result !== 'number') return
    const date = new Date(now).toISOString()
    db.query(`UPDATE push_subscriptions SET lastCheckedAt=?,lastAcceptedAt=coalesce(?,lastAcceptedAt) WHERE id=?`)
      .run(date, accepted ? date : null, job.subscriptionId)
    if (result === 404 || result === 410) revoke(db, job.subscriptionId, now)
  }).immediate()
}

export async function runPushOnce(db: Database, credentials: Vapid, io: Transport, clock = Date.now) {
  const job = claim(db, clock())
  if (!job) return false
  const row = db.query<{ endpoint: string; auth: string; p256dh: string }, [string]>(
    'SELECT endpoint,auth,p256dh FROM push_subscriptions WHERE id=? AND active=1').get(job.subscriptionId)
  const event = job.eventId ? db.query<StoredNotice, [string]>(`SELECT
    id,category,status,severity,operationId,pushPolicy,summary FROM assistant_events WHERE id=?`).get(job.eventId) : null
  let result: Result = 'skipped'
  // Only an explicit owner test can bypass automatic notification preferences.
  if (row && (job.eventId === null || (event && allowed(db, settings(db), event, clock())))) {
    const subscription = { endpoint: row.endpoint, keys: { auth: row.auth, p256dh: row.p256dh } }
    try {
      result = await sendPush(io, subscription, credentials, () => prepare(db, job, event, clock()))
    } catch { result = 'network' }
  }
  finish(db, job, result, clock())
  return true
}

export function startPushWorker(db: Database): () => void {
  const credentials = vapid()
  if (!credentials) return () => {}
  let stopped = false
  let timer: ReturnType<typeof setTimeout>
  let cleanupAt = 0
  async function tick() {
    try {
      const now = Date.now()
      if (now >= cleanupAt) {
        db.query(`DELETE FROM push_outbox WHERE state IN ('accepted','permanent_failed','skipped') AND updatedAt<?`)
          .run(now - 7 * 86_400_000)
        cleanupAt = now + 3_600_000
      }
      await runPushOnce(db, credentials!, transport)
    } catch {
      // A failed DB write is recovered through the lease. Never log provider errors or endpoints.
      if (!stopped) console.warn('Push worker: временная ошибка очереди')
    }
    if (!stopped) timer = setTimeout(tick, 1000)
  }
  timer = setTimeout(tick, 0)
  return () => { stopped = true; clearTimeout(timer) }
}
