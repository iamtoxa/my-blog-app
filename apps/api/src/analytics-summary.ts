import type { Database } from 'bun:sqlite'
import { channels, checkpoints, sources, type Card } from '@blog/shared'
import { z } from 'zod'
import { fail, operation } from './domain'
import { iso, localClock, opaqueId, windows } from './analytics-common'
import { publishedTime } from './analytics-due'
import { decodeSnapshot, type AccountSnapshot, type PublicationSnapshot } from './analytics-snapshots'

const input = z.strictObject({
  platform: z.enum(channels), accountId: opaqueId.optional(), dateFrom: z.iso.date(), dateTo: z.iso.date(),
  groupBy: z.enum(['format', 'topic', 'none']), checkpoint: z.enum(checkpoints).optional(), source: z.enum(sources).optional(),
})
type Source = PublicationSnapshot['source']
type Item = Pick<Card, 'id' | 'title' | 'format' | 'topicId' | 'publishedAt' | 'date' | 'permalink' |
  'externalAccountId' | 'externalAccountHandle'> & { topicName: string | null }
type Row = { item: Item; snapshot: PublicationSnapshot | null }

// Search for the first instant of the local day instead of assuming a fixed offset or 24-hour days.
export function boundary(date: string, local: ReturnType<typeof localClock>) {
  const day = Date.parse(date)
  let low = day - 86_400_000
  let high = day + 86_400_000
  while (low < high) {
    const mid = Math.floor((low + high) / 2)
    if (local(mid).date < date) low = mid + 1
    else high = mid
  }
  return iso(low)
}

function accountStats(db: Database, platform: string, accountId: string, source: Source | null, start: string, end: string) {
  const filter = source ? ' AND source = ?' : ''
  const params = source ? [platform, accountId, source] : [platform, accountId]
  const period = db.query<AccountSnapshot, string[]>(`SELECT * FROM account_metric_snapshots
    WHERE platform = ? AND accountId = ?${filter} AND periodStart = ? AND periodEnd = ? ORDER BY capturedAt DESC, id DESC LIMIT 1`)
    .get(...params, start, end)
  const selected = source ?? period?.source
  const point = `SELECT * FROM account_metric_snapshots WHERE platform = ? AND accountId = ?
    AND periodStart IS NULL AND followers IS NOT NULL AND capturedAt < ?`
  const current = db.query<AccountSnapshot, string[]>(`${point} AND capturedAt >= ? ${selected ? 'AND source = ?' : ''}
    ORDER BY capturedAt DESC, source LIMIT 1`).get(platform, accountId, end, start, ...(selected ? [selected] : []))
  const previous = current && db.query<AccountSnapshot, string[]>(`${point} AND source = ? ORDER BY capturedAt DESC LIMIT 1`)
    .get(platform, accountId, current.capturedAt, current.source)
  return { accountId, source: selected ?? current?.source ?? null, period, current, previous,
    followersDelta: current?.followers != null && previous?.followers != null ? current.followers - previous.followers : null }
}

const additive = ['views', 'reach', 'likes', 'comments', 'shares', 'saves', 'follows', 'profileVisits',
  'nonFollowerReach', 'followerReach', 'totalWatchTimeMs'] as const
type Metric = typeof additive[number]
function aggregate(rows: Row[]) {
  const samples = rows.flatMap(row => row.snapshot ? [row.snapshot] : [])
  const ages = new Set(samples.map(s => s.checkpoint === 'custom' ? `custom:${s.ageMinutes}` : s.checkpoint))
  const reason = !samples.length ? 'Нет подходящих замеров' : ages.size > 1 ? 'Разный возраст замеров' : null
  const totals = {} as Record<Metric, number | null>
  const knownCounts = {} as Record<Metric, number>
  for (const key of additive) {
    const values = samples.flatMap(s => s[key] == null ? [] : [s[key]])
    knownCounts[key] = values.length
    totals[key] = reason || !values.length ? null : values.reduce((a, b) => a + b, 0)
  }
  return { publicationCount: rows.length, sampleSize: samples.length, missingCount: rows.length - samples.length,
    totals, knownCounts, reason }
}

export const summary = operation('Срез по локальным датам публикаций. Один источник, ближайший замер в окне или последний без интерполяции.',
  input, (store, { platform, accountId, dateFrom, dateTo, groupBy, checkpoint, source }) => {
    if (dateFrom > dateTo) fail('INVALID_ARGUMENT', 'Начало периода позже окончания')
    const { timezone, officialStartDate } = store.settings()
    const local = localClock(timezone)
    const start = boundary(dateFrom, local)
    const end = boundary(iso(Date.parse(dateTo) + 86_400_000).slice(0, 10), local)
    const { db } = store
    const hasExperiments = db.query(`SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'experiment_items'`).get()
    const statuses = hasExperiments ? `(SELECT json_group_array(DISTINCT e.status) FROM experiment_items l
      JOIN experiments e ON e.id = l.experimentId WHERE l.itemId = i.id)` : "'[]'"
    const common = `i.status = 'published' AND i.archivedAt IS NULL AND coalesce(i.externalPlatform, i.channel) = ?
      ${accountId ? 'AND i.externalAccountId = ?' : ''}`
    const time = publishedTime.replace('publishedAt', 'i.publishedAt')
    const range = `i.publishedAt IS NOT NULL AND ${time} >= ? AND ${time} < ?`
    const params = [platform, ...(accountId ? [accountId] : []), start, end]
    const projection = `SELECT i.id AS id, i.title, i.format, i.topicId, i.publishedAt AS publishedAt, i.date, i.permalink,
      i.externalAccountId, i.externalAccountHandle, t.name AS topicName, ${statuses} AS statuses
      FROM items i LEFT JOIN topics t ON t.id = i.topicId WHERE ${common}`
    // Keep legacy calendar dates separate so that both date ranges can use their indexes.
    const items = db.query<Item & { statuses: string }, string[]>(`${projection} AND ${range}
      UNION ALL ${projection} AND i.publishedAt IS NULL AND i.date BETWEEN ? AND ?
      ORDER BY publishedAt DESC, id DESC`).all(...params, platform, ...(accountId ? [accountId] : []), dateFrom, dateTo)

    const target = checkpoint && checkpoint !== 'custom' ? windows[checkpoint].hours : null
    const order = target ? `abs(round((julianday(s.capturedAt) - julianday(s.publishedAt)) * 86400000) - ?),` : ''
    const candidates = db.query<PublicationSnapshot, (string | number)[]>(`WITH ranked AS (
        SELECT s.id, row_number() OVER (PARTITION BY s.itemId, s.source ORDER BY ${order} s.capturedAt DESC) AS position
        FROM items i JOIN publication_metric_snapshots s ON s.itemId = i.id
        WHERE ${common} AND ${range}
          AND julianday(s.publishedAt) = julianday(i.publishedAt)
          ${checkpoint ? 'AND s.checkpoint = ?' : ''} ${source ? 'AND s.source = ?' : ''}
      ) SELECT s.* FROM ranked r JOIN publication_metric_snapshots s ON s.id = r.id WHERE r.position = 1`)
      .all(...(target ? [target * 3600000] : []), ...params, ...(checkpoint ? [checkpoint] : []), ...(source ? [source] : []))
    const bySource = new Map<Source, Map<string, PublicationSnapshot>>()
    for (const candidate of candidates) {
      const measurements = bySource.get(candidate.source) ?? new Map<string, PublicationSnapshot>()
      measurements.set(candidate.itemId, decodeSnapshot(candidate))
      bySource.set(candidate.source, measurements)
    }
    const availableSources = [...bySource.keys()].sort((a, b) =>
      bySource.get(b)!.size - bySource.get(a)!.size || a.localeCompare(b))
    const chosen = source ?? availableSources[0] ?? null
    const account = accountId ? accountStats(db, platform, accountId, chosen, start, end) : null
    const selected = chosen ? bySource.get(chosen) : undefined
    const rows = items.map(({ statuses, ...item }) => {
      const snapshot = selected?.get(item.id) ?? null
      const localDate = item.publishedAt ? local(item.publishedAt).date : item.date
      return { item: { ...item, localDate, beforeOfficialStart: !!localDate && localDate < officialStartDate }, snapshot,
        experimentStatuses: JSON.parse(statuses) as string[],
        savesPerView: snapshot?.views && snapshot.saves != null ? snapshot.saves / snapshot.views : null,
        sharesPerView: snapshot?.views && snapshot.shares != null ? snapshot.shares / snapshot.views : null }
    })
    const buckets = new Map<string | null, Row[]>()
    for (const row of rows) {
      const key = groupBy === 'format' ? row.item.format : groupBy === 'topic' ? row.item.topicId : 'all'
      const bucket = buckets.get(key) ?? []
      bucket.push(row)
      buckets.set(key, bucket)
    }
    const groups = [...buckets].map(([key, bucket]) => {
      const stats = aggregate(bucket)
      return { key, label: groupBy === 'topic' ? bucket[0].item.topicName : key, ...stats,
        reason: key === null ? 'Не указана группа публикации' : stats.reason }
    })
    const stats = aggregate(rows)
    const warnings: string[] = []
    if (stats.reason) warnings.push(stats.reason)
    if (availableSources.length > 1) warnings.push(`Несколько источников. Выбран ${chosen} по числу публикаций с замером.`)
    if (stats.missingCount) warnings.push(`Нет подходящего замера у ${stats.missingCount} публикаций.`)
    if (groups.some(group => group.sampleSize < 3)) warnings.push('Мало наблюдений: менее трёх в группе.')
    if (rows.some(row => row.snapshot?.qualityNote)) warnings.push('Есть оговорки к качеству данных — см. qualityNote.')
    if (rows.some(row => row.snapshot && (row.snapshot.reach == null || row.snapshot.saves == null))) {
      warnings.push('Часть внутренней статистики недоступна.')
    }
    if (rows.some(row => row.item.beforeOfficialStart)) warnings.push('Включены публикации до официального старта блога.')
    return { platform, accountId: accountId ?? null, source: chosen ?? account?.source ?? null, availableSources,
      dateFrom, dateTo, timezone, officialStartDate, periodStart: start, periodEnd: end, groupBy,
      checkpoint: checkpoint ?? null, window: target && checkpoint && checkpoint !== 'custom' ? windows[checkpoint] : null,
      method: 'Локальные даты включительно, UTC [periodStart, periodEnd). ' +
        (target ? 'Ближайший к контрольной точке замер, при равенстве — более поздний. ' : 'Последний подходящий замер. ') +
        'Суммы только известных значений одного возраста и источника. Охват по публикациям не уникален за период. ' +
        'PerView — доля от просмотров. Статистика аккаунта за период — только точное совпадение границ.',
      ...stats, groups, warnings, rows, account }
  })
