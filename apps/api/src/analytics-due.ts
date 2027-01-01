import { channels } from '@blog/shared'
import { z } from 'zod'
import { fail, operation } from './domain'
import { iso, minute, opaqueId, page, pagination, standard, type Standard, utc, windows } from './analytics-common'

const input = z.strictObject({
  platform: z.enum(channels).optional(), accountId: opaqueId.optional(), asOf: utc.optional(),
  horizonHours: z.number().min(0).max(24 * 365).optional(), includeOverdue: z.boolean().optional(), ...page,
})

// Normalize V2 timestamps with or without fractional seconds. The expression matches the index.
export const publishedTime = `strftime('%Y-%m-%dT%H:%M:%fZ', publishedAt)`
type Candidate = { itemId: string; publishedAt: string; permalink: string | null }
type Due = Candidate & {
  checkpoint: Standard; dueAt: string; overdueMinutes: number; windowStart: string; windowEnd: string; missed: boolean
}

export const listDue = operation('Ближайшие и открытые окна замеров. includeOverdue также включает пропущенные окна (missed).',
  input, ({ db }, { platform, accountId, asOf, horizonHours = 24, includeOverdue = false, limit = 50, cursor }) => {
    const { after, encode } = pagination(['due', platform, accountId, horizonHours, includeOverdue], cursor)
    const at = asOf ? iso(asOf) : after?.asOf ?? iso(Date.now())
    if (after && after.asOf !== at) fail('INVALID_ARGUMENT', 'Изменена дата расчёта очереди')
    const now = Date.parse(at)
    const due: Due[] = []
    // Each queue is ordered by publication time plus a constant. Seek on that index first,
    // then merge at most three bounded pages, rather than sorting the whole publication history.
    for (const checkpoint of standard) {
      const { hours, tolerance } = windows[checkpoint]
      const offset = hours * 60 * minute
      const radius = tolerance * 60 * minute
      const conditions = ["status = 'published'", 'archivedAt IS NULL', 'publishedAt IS NOT NULL', `${publishedTime} <= ?`]
      const params = [iso(Math.min(now, now + Math.max(horizonHours, tolerance) * 60 * minute - offset))]
      if (!includeOverdue) { conditions.push(`${publishedTime} >= ?`); params.push(iso(now - offset - radius)) }
      if (platform) { conditions.push('coalesce(externalPlatform, channel) = ?'); params.push(platform) }
      if (accountId) { conditions.push('externalAccountId = ?'); params.push(accountId) }
      if (after) {
        conditions.push(`(${publishedTime}, id) > (?, ?)`)
        params.push(iso(Date.parse(after.time) - offset), after.id)
      }
      conditions.push(`NOT EXISTS (SELECT 1 FROM publication_metric_snapshots s WHERE s.itemId = items.id
        AND s.checkpoint = ? AND s.capturedAt <= ? AND julianday(s.publishedAt) = julianday(items.publishedAt))`)
      const candidates = db.query<Candidate, (string | number)[]>(`SELECT id AS itemId, publishedAt, permalink FROM items
        WHERE ${conditions.join(' AND ')} ORDER BY ${publishedTime}, id LIMIT ?`).all(...params, checkpoint, at, limit + 1)
      for (const item of candidates) {
        const target = Date.parse(item.publishedAt) + offset
        due.push({ ...item, checkpoint, dueAt: iso(target), windowStart: iso(target - radius), windowEnd: iso(target + radius),
          overdueMinutes: Math.max(0, Math.floor((now - target) / minute)), missed: now > target + radius })
      }
    }
    due.sort((a, b) => Date.parse(a.dueAt) - Date.parse(b.dueAt) || (a.itemId < b.itemId ? -1 : 1))
    const last = due[limit - 1]
    return { asOf: at, due: due.slice(0, limit), nextCursor: due.length > limit ? encode(last.dueAt, last.itemId, at) : null }
  })
