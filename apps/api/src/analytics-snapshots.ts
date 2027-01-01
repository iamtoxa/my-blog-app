import type { Database } from 'bun:sqlite'
import { channels, checkpoints, sources } from '@blog/shared'
import { z } from 'zod'
import { fail, once, operation } from './domain'
import type { Store } from './store'
import { handle, idempotencyKey, iso, minute, opaqueId, page, pagination, standard, utc, windows } from './analytics-common'

const count = z.int().nonnegative().nullish()
const value = z.number().nonnegative().nullish()
const percentage = z.number().min(0).max(100).nullish()
const common = {
  capturedAt: utc, source: z.enum(sources), sourceRef: z.string().trim().max(2048).nullish(), idempotencyKey,
}
const publicationMetrics = {
  views: count, reach: count, likes: count, comments: count, shares: count, saves: count, follows: count,
  profileVisits: count, nonFollowerReach: count, followerReach: count, nonFollowerReachPct: percentage,
  totalWatchTimeMs: value, avgWatchTimeMs: value, durationSec: z.number().positive().nullish(),
  avgWatchedPct: value, skipRatePct: percentage,
}
const accountMetrics = {
  followers: count, following: count, postCount: count, reach: count, views: count,
  interactions: count, gainedFollowers: count, lostFollowers: count,
}
const publicationInput = z.strictObject({
  itemId: z.uuid(), ...common, ...publicationMetrics, publishedAt: utc.optional(),
  checkpoint: z.enum(checkpoints).optional(), isPossibleTrial: z.boolean().nullish(),
  qualityNote: z.string().trim().max(4000).nullish(),
})
const accountInput = z.strictObject({
  platform: z.enum(channels), accountId: opaqueId, accountHandle: handle, ...common, ...accountMetrics,
  periodStart: utc.nullish(), periodEnd: utc.nullish(),
})
const history = { source: z.enum(sources).optional(), capturedFrom: utc.optional(), capturedTo: utc.optional(), ...page }
const publicationList = z.strictObject({ itemId: z.uuid(), ...history, checkpoint: z.enum(checkpoints).optional() })
const accountList = z.strictObject({ platform: z.enum(channels), accountId: opaqueId, ...history })

const publications = 'publication_metric_snapshots'
const accounts = 'account_metric_snapshots'
type Table = typeof publications | typeof accounts
type MetricColumns<T> = { [K in keyof T]: number | null }
type Base = {
  id: string; capturedAt: string; ingestedAt: string; source: typeof sources[number]
  sourceRef: string | null; idempotencyKey: string | null
}
export type PublicationSnapshot = Base & MetricColumns<typeof publicationMetrics> & {
  itemId: string; publishedAt: string; ageMinutes: number; checkpoint: typeof checkpoints[number]
  qualityNote: string | null; isPossibleTrial: boolean | null
}
export type AccountSnapshot = Base & MetricColumns<typeof accountMetrics> & {
  platform: string; accountId: string; accountHandle: string | null; periodStart: string | null; periodEnd: string | null
}

// Both the column names and the INSERT fields come from these fixed schema maps, never request keys.
function columns(metrics: Record<string, z.ZodType>) {
  return Object.entries(metrics).map(([name, schema]) =>
    `${name} ${schema === count ? 'INTEGER' : 'REAL'} CHECK (${name} >= 0)`).join(',\n')
}

export function initSnapshots(db: Database) {
  const base = `id TEXT PRIMARY KEY NOT NULL, capturedAt TEXT NOT NULL, ingestedAt TEXT NOT NULL,
    source TEXT NOT NULL, sourceRef TEXT, idempotencyKey TEXT`
  db.run(`CREATE TABLE IF NOT EXISTS publication_metric_snapshots (
      ${base}, itemId TEXT NOT NULL REFERENCES items(id), publishedAt TEXT NOT NULL,
      ageMinutes INTEGER NOT NULL CHECK(ageMinutes >= 0), checkpoint TEXT NOT NULL,
      isPossibleTrial INTEGER CHECK(isPossibleTrial IN (0,1)), qualityNote TEXT,
      ${columns(publicationMetrics)},
      UNIQUE(itemId, source, capturedAt), UNIQUE(itemId, source, idempotencyKey)
    );
    CREATE INDEX IF NOT EXISTS publication_history ON publication_metric_snapshots(itemId, capturedAt DESC, id DESC);
    CREATE INDEX IF NOT EXISTS publication_window ON publication_metric_snapshots(itemId, checkpoint, capturedAt DESC, id DESC);
    CREATE INDEX IF NOT EXISTS publication_comparison ON publication_metric_snapshots(itemId, source, checkpoint, capturedAt DESC);
    CREATE TABLE IF NOT EXISTS account_metric_snapshots (
      ${base}, platform TEXT NOT NULL, accountId TEXT NOT NULL, accountHandle TEXT,
      periodStart TEXT, periodEnd TEXT, ${columns(accountMetrics)},
      CHECK ((periodStart IS NULL AND periodEnd IS NULL) OR
        (periodStart IS NOT NULL AND periodEnd IS NOT NULL AND periodStart < periodEnd)),
      UNIQUE(platform, accountId, source, idempotencyKey)
    );
    CREATE UNIQUE INDEX IF NOT EXISTS account_measurement ON account_metric_snapshots(
      platform, accountId, source, capturedAt, coalesce(periodStart,''), coalesce(periodEnd,''));
    CREATE INDEX IF NOT EXISTS account_history ON account_metric_snapshots(platform, accountId, capturedAt DESC, id DESC);
    CREATE INDEX IF NOT EXISTS account_source_history ON account_metric_snapshots(platform, accountId, source, capturedAt DESC, id DESC);
    CREATE INDEX IF NOT EXISTS account_period ON account_metric_snapshots(platform, accountId, periodStart, periodEnd, source, capturedAt DESC)`)
}

function measurements<T extends object>(schema: T, input: Partial<Record<keyof T, number | null>>) {
  const values = {} as MetricColumns<T>
  for (const key in schema) values[key] = input[key] ?? null
  return values
}

export function decodeSnapshot(row: PublicationSnapshot) {
  if (row.isPossibleTrial != null) row.isPossibleTrial = Boolean(row.isPossibleTrial)
  return row
}

type Fields = Record<string, number | string | null>
function append(store: Store, table: Table, identity: Fields, data: Fields, key?: string) {
  const fields = { ...identity, ...data }
  const scope = table === publications ? [fields.itemId, fields.source] : [fields.platform, fields.accountId, fields.source]
  // Remember aliases too: retrying an existing measurement with a new key reserves that key
  // without mutating the original snapshot or its first key.
  const result = once(store, JSON.stringify([table, ...scope]), key, fields, () => {
    const where = Object.keys(identity).map(name => `${name} IS ?`).join(' AND ')
    const existing = store.db.query<Fields, (string | number | null)[]>(`SELECT * FROM ${table} WHERE ${where}`)
      .get(...Object.values(identity))
    if (existing) {
      if (Object.keys(fields).some(name => existing[name] !== fields[name])) {
        fail('CONFLICT', 'Для этого замера уже сохранены другие данные')
      }
      return { id: existing.id, action: 'unchanged' }
    }
    const row = { ...fields, id: crypto.randomUUID(), ingestedAt: iso(Date.now()), idempotencyKey: key ?? null }
    const names = Object.keys(row)
    store.db.query(`INSERT INTO ${table} (${names.join(',')}) VALUES (${names.map(() => '?').join(',')})`)
      .run(...Object.values(row))
    return { id: row.id, action: 'created' }
  })
  const { id, action } = result.value as { id: string; action: 'created' | 'unchanged' }
  const snapshot = store.db.query<PublicationSnapshot | AccountSnapshot, [string]>(`SELECT * FROM ${table} WHERE id = ?`).get(id)
  if (!snapshot) fail('NOT_FOUND', 'Замер не найден')
  if ('itemId' in snapshot) decodeSnapshot(snapshot)
  return { snapshot, action: result.repeated ? 'unchanged' : action }
}

export const savePublication = operation('Сохранить неизменяемый замер публикации. Возраст и контрольное окно определяются по времени замера.',
  publicationInput, (store, input) => {
    const { itemId, source } = input
    const metrics = measurements(publicationMetrics, input)
    if (input.isPossibleTrial == null && Object.values(metrics).every(n => n === null)) {
      fail('INVALID_ARGUMENT', 'Укажите хотя бы один измеренный показатель')
    }
    const item = store.read(itemId)
    if (!item.publishedAt || item.status !== 'published') fail('INVALID_ARGUMENT', 'Не подтверждено время публикации')
    const publishedAt = iso(item.publishedAt)
    if (input.publishedAt && iso(input.publishedAt) !== publishedAt) fail('CONFLICT', 'Время публикации не совпадает с карточкой')
    const capturedAt = iso(input.capturedAt)
    const elapsed = Date.parse(capturedAt) - Date.parse(publishedAt)
    if (elapsed < 0) fail('INVALID_ARGUMENT', 'Замер раньше публикации')
    const checkpoint = standard.find(key => {
      const { hours, tolerance } = windows[key]
      return Math.abs(elapsed - hours * 60 * minute) <= tolerance * 60 * minute
    }) ?? 'custom'
    if (input.checkpoint && input.checkpoint !== checkpoint) fail('INVALID_ARGUMENT', 'Контрольная точка не соответствует возрасту')
    return append(store, publications, { itemId, source, capturedAt }, {
      publishedAt, ageMinutes: Math.floor(elapsed / minute), checkpoint, ...metrics,
      isPossibleTrial: input.isPossibleTrial == null ? null : Number(input.isPossibleTrial),
      qualityNote: input.qualityNote || null, sourceRef: input.sourceRef || null,
    }, input.idempotencyKey)
  })

export const saveAccount = operation('Сохранить замер аккаунта. Для интервальной статистики укажите обе UTC-границы периода.',
  accountInput, (store, input) => {
    const { platform, accountId, source } = input
    const metrics = measurements(accountMetrics, input)
    if (Object.values(metrics).every(n => n === null)) fail('INVALID_ARGUMENT', 'Укажите хотя бы один измеренный показатель')
    const periodStart = input.periodStart ? iso(input.periodStart) : null
    const periodEnd = input.periodEnd ? iso(input.periodEnd) : null
    const aggregate = [metrics.reach, metrics.views, metrics.interactions, metrics.gainedFollowers, metrics.lostFollowers]
    if ((!periodStart && aggregate.some(n => n !== null)) || (periodStart === null) !== (periodEnd === null)
      || (periodStart && periodEnd && periodStart >= periodEnd)) {
      fail('INVALID_ARGUMENT', 'Укажите начало и конец непустого периода')
    }
    return append(store, accounts, { platform, accountId, source, capturedAt: iso(input.capturedAt), periodStart, periodEnd }, {
      accountHandle: input.accountHandle || null, ...metrics, sourceRef: input.sourceRef || null,
    }, input.idempotencyKey)
  })

function list(store: Store, input: z.infer<typeof publicationList> | z.infer<typeof accountList>) {
  const table = 'itemId' in input ? publications : accounts
  const filters: Record<string, string> = {}
  if ('itemId' in input) {
    store.read(input.itemId)
    filters.itemId = input.itemId
    if (input.checkpoint) filters.checkpoint = input.checkpoint
  } else {
    filters.platform = input.platform
    filters.accountId = input.accountId
  }
  if (input.source) filters.source = input.source
  const from = input.capturedFrom && iso(input.capturedFrom)
  const to = input.capturedTo && iso(input.capturedTo)
  if (from && to && from > to) fail('INVALID_ARGUMENT', 'Некорректный диапазон дат')
  const { after, encode } = pagination([table, filters, from, to], input.cursor)
  const conditions = Object.keys(filters).map(name => `${name} = ?`)
  const params = Object.values(filters)
  if (from) { conditions.push('capturedAt >= ?'); params.push(from) }
  if (to) { conditions.push('capturedAt <= ?'); params.push(to) }
  if (after) { conditions.push('(capturedAt, id) < (?, ?)'); params.push(after.time, after.id) }
  const limit = input.limit ?? 50
  const snapshots = store.db.query<PublicationSnapshot | AccountSnapshot, (string | number)[]>(
    `SELECT * FROM ${table} WHERE ${conditions.join(' AND ')} ORDER BY capturedAt DESC, id DESC LIMIT ?`,
  ).all(...params, limit + 1)
  const more = snapshots.length > limit
  if (more) snapshots.pop()
  for (const row of snapshots) if ('itemId' in row) decodeSnapshot(row)
  const last = snapshots.at(-1)
  return { snapshots, nextCursor: more && last ? encode(last.capturedAt, last.id) : null }
}

export const listPublication = operation('История замеров публикации от новых к старым, границы UTC включительно.', publicationList, list)
export const listAccount = operation('История замеров одного аккаунта от новых к старым, границы UTC включительно.', accountList, list)
