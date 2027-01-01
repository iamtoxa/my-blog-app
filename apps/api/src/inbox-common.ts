import { requestStatuses, type Actor, type InboxRequest, type RequestStatus } from '@blog/shared'
import type { Database } from 'bun:sqlite'
import { z } from 'zod'
import { iso, page } from './analytics-common'
import { eventDetail } from './assistant'
import { fail } from './domain'
import { signalInfo, supersedeSignals } from './signal'

export type RequestRow = Omit<InboxRequest, 'response' | 'artifacts' | 'signalState' | 'signalErrorCode' | 'signalAcceptedAt'> & {
  leaseId: string | null; leaseExpiresAt: string | null; claimedBy: 'producer' | null; claimKey: string | null
}
type Stored = Omit<RequestRow, 'related'> & { related: string }
const decode = (row: Stored): RequestRow => ({ ...row, related: JSON.parse(row.related) })
export const messageText = (limit: number) => z.string().min(1).max(limit)
  .regex(/^[^\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]+$/).refine(text => !!text.trim())
export const requestListSchema = z.strictObject({ threadId: z.uuid().optional(), status: z.enum(requestStatuses).optional(), ...page })
export function readRequest(db: Database, id: string) {
  const row = db.query<Stored, [string]>("SELECT * FROM assistant_requests WHERE actorKind='owner' AND id=?").get(id)
  if (!row) fail('NOT_FOUND', 'Сообщение не найдено')
  return decode(row)
}
export function present(db: Database, row: RequestRow): InboxRequest {
  const { leaseId, leaseExpiresAt, claimedBy, claimKey, ...visible } = row
  const reply = row.responseEventId ? eventDetail(db, row.responseEventId) : null
  return { ...visible, ...signalInfo(db, row.id), response: reply?.event ?? null, artifacts: reply?.artifacts ?? [] }
}
export function record(db: Database, row: RequestRow, from: RequestStatus | null, actor: Actor, reason: string) {
  db.query(`INSERT INTO assistant_request_transitions(requestId,fromStatus,toStatus,timestamp,actorKind,revision,safeReason)
    VALUES(?,?,?,?,?,?,?)`).run(row.id, from, row.status, row.updatedAt, actor, row.revision, reason)
}
export function transition(db: Database, row: RequestRow, to: RequestStatus, actor: Actor, reason: string, changes: Partial<RequestRow>) {
  if (row.status !== 'queued' && row.status !== 'in_progress') fail('CONFLICT', 'Запрос уже закрыт', row.revision)
  const next = { ...row, ...changes, status: to, updatedAt: iso(Date.now()), revision: row.revision + 1 }
  if (to !== 'in_progress') next.leaseId = next.leaseExpiresAt = null
  if (next.responseEventId) {
    const job = db.query<{ createdAt: number }, [string]>('SELECT createdAt FROM push_outbox WHERE eventId=? LIMIT 1').get(next.responseEventId)
    next.pushQueuedAt = job ? iso(job.createdAt) : null
  }
  const saved = db.query(`UPDATE assistant_requests SET status=?,updatedAt=?,revision=?,claimedAt=?,finishedAt=?,leaseId=?,
    leaseExpiresAt=?,claimedBy=?,claimKey=?,attempts=?,progressText=?,cancellationRequestedAt=?,responseEventId=?,lastErrorCode=?,pushQueuedAt=?
    WHERE id=? AND revision=? AND status=? AND leaseId IS ?`).run(to, next.updatedAt, next.revision, next.claimedAt, next.finishedAt,
      next.leaseId, next.leaseExpiresAt, next.claimedBy, next.claimKey, next.attempts, next.progressText, next.cancellationRequestedAt,
      next.responseEventId, next.lastErrorCode, next.pushQueuedAt, row.id, row.revision, row.status, row.leaseId)
  if (!saved.changes) fail('CONFLICT', 'Запрос изменился')
  if (row.status === 'queued') supersedeSignals(db, row.id)
  record(db, next, row.status, actor, reason)
  return next
}

// Commit expiry independently: rejecting a late resolve must not undo the review flag.
export function expireRequests(db: Database) {
  const now = iso(Date.now())
  const due = db.query<Stored, [string]>("SELECT * FROM assistant_requests WHERE status='in_progress' AND leaseExpiresAt<=?")
  if (!due.get(now)) return
  db.transaction(() => {
    for (const row of due.all(now)) transition(db, decode(row), 'needs_review', 'system', 'lease_expired', { lastErrorCode: 'LEASE_EXPIRED' })
  }).immediate()
}
export function activeCount(db: Database) {
  return db.query<{ n: number }, []>("SELECT count(*) n FROM assistant_requests WHERE status IN ('queued','in_progress')").get()!.n
}
export function listRequests(db: Database, { status, threadId, limit = 25, cursor }: z.output<typeof requestListSchema>, producer: boolean) {
  const scope = Bun.hash(JSON.stringify([producer, threadId, status])).toString(16)
  const conditions = ["actorKind='owner'"]
  const args: (string | number)[] = []
  const fifo = producer && status === 'queued'
  if (threadId) { conditions.push('threadId=?'); args.push(threadId) }
  if (status) { conditions.push('status=?'); args.push(status) }
  if (cursor !== undefined) {
    const [key, sequence, extra] = Buffer.from(cursor, 'base64url').toString().split(':')
    if (key !== scope || extra !== undefined || !/^[1-9]\d*$/.test(sequence) || !Number.isSafeInteger(Number(sequence))) {
      fail('INVALID_ARGUMENT', 'Курсор не соответствует фильтрам')
    }
    conditions.push(fifo ? 'sequence>?' : 'sequence<?'); args.push(Number(sequence))
  }
  const sql = `FROM assistant_requests WHERE ${conditions.join(' AND ')} ORDER BY sequence ${fifo ? 'ASC' : 'DESC'} LIMIT ?`
  const rows = producer ? db.query<Pick<RequestRow, 'id' | 'sequence' | 'status' | 'createdAt' | 'updatedAt' | 'revision'>, (string | number)[]>(
    `SELECT id,sequence,status,createdAt,updatedAt,revision ${sql}`).all(...args, limit + 1)
    : db.query<Stored, (string | number)[]>(`SELECT * ${sql}`).all(...args, limit + 1).map(row => present(db, decode(row)))
  const nextCursor = rows.length > limit ? Buffer.from(`${scope}:${rows[limit - 1].sequence}`).toString('base64url') : null
  return { requests: rows.slice(0, limit), nextCursor, activeCount: activeCount(db) }
}
export function history(db: Database, row: RequestRow) {
  // Only prior claimed work in the same conversation. Never expose a queued or withdrawn draft.
  return db.query<Stored, [string, number, string | null]>(`SELECT * FROM assistant_requests WHERE threadId=? AND sequence<?
    AND claimedAt IS NOT NULL ORDER BY (id IS ?) DESC,sequence DESC LIMIT 5`).all(row.threadId, row.sequence, row.replyToRequestId ?? row.retryOfRequestId)
    .map(entry => present(db, decode(entry)))
}
