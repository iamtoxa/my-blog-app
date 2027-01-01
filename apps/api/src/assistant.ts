import { assistantCategories, assistantSections, assistantStatuses, type Actor, type AssistantEvent, type AssistantLink, type AssistantPage } from '@blog/shared'
import type { Database } from 'bun:sqlite'
import { z } from 'zod'
import { iso, localClock, opaqueId, page, pagination, utc } from './analytics-common'
import { boundary } from './analytics-summary'
import { artifactMeta } from './artifacts'
import { fail, once, operation } from './domain'
import { enqueuePush } from './push-queue'
import { id } from './validation'

const category = z.enum(assistantCategories)
const status = z.enum(assistantStatuses)
const label = z.string().trim().min(1).max(100).optional()
const link = z.union([
  z.strictObject({ kind: z.enum(['item', 'experiment', 'assistant_event', 'artifact']), id, label }),
  z.strictObject({ kind: z.literal('section'), section: z.enum(assistantSections), label }),
  z.strictObject({ kind: z.literal('analytics'), label }),
])
const count = z.int().min(0).max(1_000_000_000)
const summary = z.strictObject({
  publishedFound: count, publishedCreated: count, publishedUpdated: count, snapshotsCreated: count,
  checkpointsMeasured: count, creditsUsed: count, creditsUsedToday: count, dailyCreditLimit: count, warningsCount: count,
}).partial()
const create = z.strictObject({
  category, status: status.default('info'), severity: z.enum(['info', 'success', 'attention', 'urgent']).default('info'),
  title: z.string().trim().min(1).max(140).regex(/^[^\u0000-\u001f\u007f-\u009f]+$/),
  body: z.string().trim().min(1).max(10000).regex(/^[^\u0000]+$/),
  occurredAt: utc.nullish(), operationId: opaqueId.nullish(), idempotencyKey: opaqueId,
  pushPolicy: z.enum(['default', 'silent']).default('default'), related: z.array(link).max(10).default([]), summary: summary.default({}),
})
const list = z.strictObject({
  category: category.optional(), status: status.optional(), operationId: opaqueId.optional(), unread: z.boolean().optional(),
  dateFrom: z.iso.date().optional(), dateTo: z.iso.date().optional(), search: z.string().trim().min(1).max(200).optional(), ...page,
})

type Row = Omit<AssistantEvent, 'related' | 'summary'> & { related: string; summary: string }
const fields = 'id,category,status,severity,title,body,createdAt,occurredAt,actorKind,operationId,pushPolicy,related,summary,readAt'
function decode(row: Row): AssistantEvent {
  return { ...row, related: JSON.parse(row.related), summary: JSON.parse(row.summary) }
}
function get(db: Database, id: string) {
  const row = db.query<Row, [string]>(`SELECT ${fields} FROM assistant_events WHERE id=?`).get(id)
  if (!row) fail('NOT_FOUND', 'Событие не найдено')
  return decode(row)
}
function checkLink(db: Database, target: z.output<typeof link>, actor: Actor) {
  if (!('id' in target)) return
  const { kind, id } = target
  if (kind === 'artifact') {
    if (!artifactMeta(db, id, actor)) fail('NOT_FOUND', 'Нет доступа к готовому PDF')
    return
  }
  const table = { item: 'items', experiment: 'experiments', assistant_event: 'assistant_events' }[kind]
  if (!db.query(`SELECT 1 FROM ${table} WHERE id=?`).get(id)) fail('NOT_FOUND', 'Связанная запись не найдена')
}
function counts(db: Database) {
  return db.query<{ cutoff: number; unreadCount: number }, []>(`SELECT coalesce(max(seq),0) AS cutoff,
    (SELECT count(*) FROM assistant_events WHERE readAt IS NULL) AS unreadCount FROM assistant_events`).get()!
}
function events(db: Database, { limit = 25, cursor, ...filters }: z.output<typeof list>): AssistantPage {
  const { category, status, operationId, search, unread, dateFrom, dateTo } = filters
  if (dateFrom && dateTo && dateFrom > dateTo) fail('INVALID_ARGUMENT', 'Проверьте период')
  const { timezone } = db.query<{ timezone: string }, []>('SELECT timezone FROM blog_settings WHERE id=1').get()!
  const { encode, after } = pagination(['assistant', timezone, filters], cursor)
  const where: string[] = []
  const params: (string | number)[] = []
  function add(condition: string, ...args: string[]) { where.push(condition); params.push(...args) }
  if (category) add('category=?', category)
  if (status) add('status=?', status)
  if (operationId) add('operationId=?', operationId)
  if (unread !== undefined) add(unread ? 'readAt IS NULL' : 'readAt IS NOT NULL')
  if (search) add("instr(fold(title || char(10) || body),?) > 0", search.toLowerCase())
  if (dateFrom || dateTo) {
    const local = localClock(timezone)
    if (dateFrom) add('occurredAt>=?', boundary(dateFrom, local))
    if (dateTo && dateTo < '9999-12-31') add('occurredAt<?', boundary(iso(Date.parse(dateTo) + 86400000).slice(0, 10), local))
  }
  if (after) add('(occurredAt,seq) < (?,(SELECT seq FROM assistant_events WHERE id=?))', after.time, after.id)
  const rows = db.query<Row, (string | number)[]>(`SELECT ${fields} FROM assistant_events
    ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY occurredAt DESC,seq DESC LIMIT ?`).all(...params, limit + 1)
  const last = rows[limit - 1]
  return { events: rows.slice(0, limit).map(decode), nextCursor: rows.length > limit ? encode(last.occurredAt, last.id) : null, ...counts(db) }
}

export const assistant = {
  create_assistant_event: operation('Записать один фактический этап работы. Повторять с тем же ключом. Очередь не означает доставку.', create,
    (store, input, actor) => {
      const { db } = store
      const { idempotencyKey, occurredAt, operationId, ...data } = input
      let pushQueuedCount = 0
      const saved = once(store, `assistant:${actor}`, idempotencyKey, input, () => {
        const createdAt = iso(Date.now())
        if (occurredAt && iso(occurredAt) > createdAt) fail('INVALID_ARGUMENT', 'Событие не может быть в будущем')
        if (db.query('SELECT 1 FROM assistant_events WHERE actorKind=? AND createdAt>=? LIMIT 1 OFFSET 59')
          .get(actor, iso(Date.now() - 60000))) fail('UNAVAILABLE', 'Лимит событий за минуту исчерпан')
        for (const target of data.related) checkLink(db, target, actor)
        const event: AssistantEvent = { ...data, id: crypto.randomUUID(), createdAt, occurredAt: occurredAt ? iso(occurredAt) : createdAt,
          actorKind: actor, operationId: operationId ?? null, readAt: null }
        db.query(`INSERT INTO assistant_events(${fields}) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,NULL)`)
          .run(event.id, event.category, event.status, event.severity, event.title, event.body, createdAt, event.occurredAt, actor,
            event.operationId, event.pushPolicy, JSON.stringify(event.related), JSON.stringify(event.summary))
        pushQueuedCount = enqueuePush(db, event)
        return { id: event.id }
      })
      return { event: get(db, (saved.value as { id: string }).id), action: saved.repeated ? 'unchanged' : 'created', pushQueuedCount }
    }),
  list_assistant_events: operation('Лента по времени события. Даты включительно в часовом поясе блога. Фильтры сохранять при пагинации.',
    list, ({ db }, input) => events(db, input)),
  get_assistant_event: operation('Прочитать событие и метаданные PDF, не меняя отметку прочтения.', z.strictObject({ id }), ({ db }, { id }) => {
    const event = get(db, id)
    const files = event.related.flatMap((target: AssistantLink) => target.kind === 'artifact' && target.id ? [target.id] : [])
    return { event, related: event.related, artifacts: [...new Set(files)].flatMap(key => artifactMeta(db, key) ?? []) }
  }),
}

export function markEvents(db: Database, input: unknown, route: { kind: 'read-all' } | { kind: 'event'; id: string; read: boolean }) {
  return db.transaction(() => {
    const now = iso(Date.now())
    if (route.kind === 'read-all') {
      const { cutoff } = z.strictObject({ cutoff: z.int().nonnegative() }).parse(input)
      if (cutoff > counts(db).cutoff) fail('INVALID_ARGUMENT', 'Обновите ленту перед отметкой')
      db.query('UPDATE assistant_events SET readAt=? WHERE readAt IS NULL AND seq<=?').run(now, cutoff)
    } else {
      z.strictObject({}).parse(input)
      const event = get(db, id.parse(route.id))
      db.query('UPDATE assistant_events SET readAt=? WHERE id=?').run(route.read ? event.readAt ?? now : null, event.id)
    }
    return counts(db)
  }).immediate()
}
