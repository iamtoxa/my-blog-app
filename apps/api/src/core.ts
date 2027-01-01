import type { Card, ItemComment, ItemEvent, Topic } from '@blog/shared'
import { z } from 'zod'
import { fail, once, operation, type Actor } from './domain'
import type { Store } from './store'
import { id } from './validation'
import { blankToNull, commentBody, decision, draft, nonempty, rating, reason, requestKey, unique, workStage } from './core-validation'
import { commentColumns, listCards, listComments, listInput, page } from './core-queries'

const revision = z.strictObject({ id, expectedRevision: z.int().positive() })
const idempotencyKey = requestKey.optional()
const commentInput = z.strictObject({
  itemId: id, body: commentBody.refine(value => Boolean(value.trim()), 'Введите комментарий'),
  kind: z.enum(['feedback', 'rationale', 'production', 'observation', 'note']).optional(), idempotencyKey,
})
const topicInput = z.strictObject({
  id: id.optional(), name: z.string().trim().min(1).max(140).optional(),
  description: z.string().max(4000).nullable().optional(),
  color: z.string().trim().regex(/^(?:#[0-9a-f]{6})?$/i).nullable().optional(),
  sortOrder: z.int().optional(), archived: z.boolean().optional(),
}).refine(({ id, ...fields }) => id ? nonempty(fields) : Boolean(fields.name), 'Укажите название нового направления или изменения')
const settingsInput = z.strictObject({
  name: z.string().trim().min(1).max(140).optional(),
  timezone: z.string().trim().min(1).max(100).refine(value => {
    if (/^[+-]/.test(value)) return false
    try {
      new Intl.DateTimeFormat('en', { timeZone: value })
      return true
    } catch { return false }
  }, 'Укажите часовой пояс IANA').optional(),
  officialStartDate: z.iso.date().optional(), weeklyTarget: z.int().nonnegative().optional(),
  restWeekdays: z.array(z.int().min(1).max(7)).max(7).refine(unique, 'Дни отдыха не должны повторяться').optional(),
}).refine(nonempty, 'Укажите изменения настроек')

export function appendComment(store: Store, itemId: string, actor: Actor, body: string, kind: ItemComment['kind'], key?: string) {
  if (!store.db.query('SELECT 1 FROM items WHERE id = ?').get(itemId)) fail('NOT_FOUND', 'Запись не найдена')
  const id = crypto.randomUUID()
  store.db.query(`INSERT INTO item_comments (id, itemId, authorKind, body, createdAt, kind, idempotencyKey)
    VALUES (?, ?, ?, ?, ?, ?, ?)`).run(id, itemId, actor, body, new Date().toISOString(), kind, key ?? null)
  return id
}

function owner(actor: Actor) {
  if (actor !== 'owner') fail('FORBIDDEN', 'Доступно только автору')
}

function saveTopic(store: Store, fields: z.infer<typeof topicInput>) {
  const { db } = store
  const existing = fields.id ? db.query<Topic, [string]>('SELECT * FROM topics WHERE id = ?').get(fields.id) : null
  if (fields.id && !existing) fail('NOT_FOUND', 'Направление не найдено')
  const name = fields.name ?? existing?.name
  if (!name) fail('INVALID_ARGUMENT', 'Укажите название направления')
  const topic: Topic = {
    id: existing?.id ?? crypto.randomUUID(), name,
    description: fields.description === undefined ? existing?.description ?? null : blankToNull(fields.description),
    color: fields.color === undefined ? existing?.color ?? null : blankToNull(fields.color),
    sortOrder: fields.sortOrder ?? existing?.sortOrder ?? 0,
    archivedAt: fields.archived === false ? null : existing?.archivedAt ?? (fields.archived ? new Date().toISOString() : null),
  }
  db.query(`INSERT INTO topics (id, name, description, color, sortOrder, archivedAt) VALUES (?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, description = excluded.description,
      color = excluded.color, sortOrder = excluded.sortOrder, archivedAt = excluded.archivedAt`)
    .run(topic.id, topic.name, topic.description, topic.color, topic.sortOrder, topic.archivedAt)
  return { topic }
}

function saved(store: Store, item: Card) {
  if (!item.date || item.archivedAt || item.status === 'published') return { item }
  const warnings: string[] = []
  if (item.time && store.db.query(`SELECT 1 FROM items WHERE channel = ? AND date = ? AND time = ?
      AND archivedAt IS NULL AND id <> ? LIMIT 1`).get(item.channel, item.date, item.time, item.id)) {
    warnings.push('На этой площадке уже есть запись в это время')
  }
  const { weeklyTarget, restWeekdays } = store.settings()
  const weekday = new Date(item.date).getUTCDay() || 7
  if (restWeekdays.includes(weekday)) warnings.push('По настройкам это день отдыха')
  const week = store.db.query<{ count: number }, [string, string, string, string]>(`SELECT count(*) AS count FROM items
    WHERE archivedAt IS NULL AND date BETWEEN date(?, ?) AND date(?, ?)`)
    .get(item.date, `${1 - weekday} days`, item.date, `${7 - weekday} days`)
  if (week && week.count > weeklyTarget) warnings.push('Превышена недельная цель')
  return warnings.length ? { item, warnings } : { item }
}

export const core = {
  list_items_v2: operation('Найти карточки по фильтрам. Для продолжения сохраните фильтры и сортировку.',
    listInput, (store, input) => listCards(store.db, input)),

  get_item_v2: operation('Прочитать полную карточку с комментариями и историей изменений.',
    z.strictObject({ id }), (store, { id }) => ({
      item: store.read(id),
      comments: store.db.query<ItemComment, [string]>(`SELECT ${commentColumns} FROM item_comments WHERE itemId = ?
        ORDER BY createdAt DESC, id DESC`).all(id),
      events: store.db.query<ItemEvent, [string]>('SELECT * FROM item_events WHERE itemId = ? ORDER BY rowid DESC').all(id),
    })),

  create_item_v2: operation('Создать карточку. Для повтора запроса используйте тот же ключ. Указывайте только оценку автора.',
    draft.extend({ idempotencyKey }), (store, input, actor) => {
      const { idempotencyKey, ...fields } = input
      const { value, repeated } = once(store, `create_item_v2:${actor}`, idempotencyKey, fields,
        () => ({ id: store.insert(fields, actor).id }))
      return { ...saved(store, store.read((value as { id: string }).id)), created: !repeated }
    }),

  update_item_v2: operation('Изменить только указанные поля. Для публикации укажите status published и publishedAt UTC.',
    revision.extend({ changes: draft.partial().refine(nonempty, 'Укажите изменения карточки') }),
    (store, { id, expectedRevision, changes }, actor) => saved(store, store.patch(id, changes, expectedRevision, actor))),

  append_item_comment: operation('Добавить отдельный комментарий от текущего пользователя, не заменяя заметки.',
    commentInput, (store, input, actor) => {
      const { itemId, body, kind = 'note', idempotencyKey } = input
      const { value } = once(store, `append_item_comment:${actor}`, idempotencyKey, { itemId, body, kind },
        () => ({ id: appendComment(store, itemId, actor, body, kind, idempotencyKey) }))
      const comment = store.db.query<ItemComment, [string]>('SELECT * FROM item_comments WHERE id = ?').get((value as { id: string }).id)
      if (!comment) fail('NOT_FOUND', 'Комментарий не найден')
      return { comment }
    }),

  list_item_comments: operation('Получить страницу комментариев, начиная с последних.',
    z.strictObject({ itemId: id, ...page }), (store, { itemId, limit, cursor }) => {
      if (!store.db.query('SELECT 1 FROM items WHERE id = ?').get(itemId)) fail('NOT_FOUND', 'Запись не найдена')
      return listComments(store.db, itemId, limit, cursor)
    }),

  set_item_decision: operation('Записать решение автора и только явно указанную им оценку или причину.',
    revision.extend({ decision, rating: rating.optional(), reason: reason.optional() }),
    (store, { id, expectedRevision, decision, rating, reason }, actor) => {
      const changes: Partial<Card> = { decision }
      if (rating !== undefined) changes.authorRating = rating
      if (reason !== undefined) changes.decisionReason = reason
      return { item: store.patch(id, changes, expectedRevision, actor) }
    }),

  set_production_stage: operation('Изменить стадию работы без переноса даты и без подтверждения публикации.',
    revision.extend({ stage: workStage }),
    (store, { id, expectedRevision, stage }, actor) => ({
      item: store.patch(id, { productionStage: stage }, expectedRevision, actor),
    })),

  list_topics: operation('Получить направления блога, при необходимости включая архив.',
    z.strictObject({ includeArchived: z.boolean().optional() }), (store, { includeArchived }) => ({
      topics: store.db.query<Topic, []>(`SELECT * FROM topics ${includeArchived ? '' : 'WHERE archivedAt IS NULL'}
        ORDER BY sortOrder, name, id`).all(),
    })),

  upsert_topic: operation('Создать направление или изменить указанные поля, включая признак архива.',
    topicInput, (store, input, actor) => {
      owner(actor)
      return saveTopic(store, input)
    }),

  archive_item: operation('По подтверждению автора переместить карточку в архив без удаления.',
    revision, (store, { id, expectedRevision }, actor) => {
      owner(actor)
      const archivedAt = store.read(id).archivedAt ?? new Date().toISOString()
      return { item: store.patch(id, { archivedAt }, expectedRevision, actor) }
    }),

  restore_item: operation('Вернуть карточку из архива в активный список.',
    revision, (store, { id, expectedRevision }, actor) => {
      owner(actor)
      return { item: store.patch(id, { archivedAt: null }, expectedRevision, actor) }
    }),

  correct_publication: operation('Только автор: подтвердить отмену факта публикации с сохранением даты и истории.',
    revision.extend({ confirm: z.literal(true) }), (store, { id, expectedRevision }, actor) => {
      owner(actor)
      return { item: store.correctPublication(id, expectedRevision, actor) }
    }),

  get_blog_settings: operation('Прочитать часовой пояс, дату старта и параметры плана блога.',
    z.strictObject({}), store => ({ settings: store.settings() })),

  update_blog_settings: operation('Изменить только переданные настройки блога.',
    z.strictObject({ changes: settingsInput }), (store, { changes }, actor) => {
      owner(actor)
      const settings = { ...store.settings(), ...changes }
      store.db.query(`UPDATE blog_settings SET name = ?, timezone = ?, officialStartDate = ?,
        weeklyTarget = ?, restWeekdays = ? WHERE id = 1`).run(settings.name, settings.timezone,
        settings.officialStartDate, settings.weeklyTarget, JSON.stringify(settings.restWeekdays))
      return { settings }
    }),
}
