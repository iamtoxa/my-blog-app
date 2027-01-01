import type { Card, ItemComment } from '@blog/shared'
import { channels, decisions, formats, priorities, stages, statuses } from '@blog/shared'
import type { Database } from 'bun:sqlite'
import { z } from 'zod'
import { fail } from './domain'
import { id } from './validation'

export const v1Columns = 'id, title, notes, channel, date, time, status, createdAt'
export const summaryColumns = `${v1Columns}, updatedAt, revision, format, topicId, tags, hook, premise, priority,
  decision, authorRating, decisionReason, productionStage, estimatedDurationSec, effortMinutes,
  origin, archivedAt, externalPlatform, externalAccountId, externalAccountHandle, externalMediaId,
  permalink, publishedAt, importedAt`

type Summary = Omit<Card, 'script' | 'shotPlan' | 'references' | 'caption'>
export type SummaryRow = Omit<Summary, 'tags'> & { tags: string }
type CardRow = SummaryRow & { script: string | null; shotPlan: string; references: string; caption: string | null }

export function readCard(db: Database, itemId: string): Card {
  const row = db.query<CardRow, [string]>(`SELECT ${summaryColumns}, script, shotPlan, "references", caption
    FROM items WHERE id = ?`).get(itemId)
  if (!row) fail('NOT_FOUND', 'Запись не найдена')
  return { ...row, tags: JSON.parse(row.tags), shotPlan: JSON.parse(row.shotPlan), references: JSON.parse(row.references) }
}

export const page = { limit: z.int().min(1).max(100).optional(), cursor: z.string().min(1).max(1024).optional() }
const sorts = {
  created_desc: ['createdAt', 'DESC'], updated_desc: ['updatedAt', 'DESC'],
  date_asc: ["coalesce(date || coalesce(time, '24:00'), '~')", 'ASC'],
  date_desc: ["coalesce(date || coalesce(time, ''), '')", 'DESC'],
  priority_desc: ["CASE priority WHEN 'urgent' THEN 4 WHEN 'high' THEN 3 WHEN 'normal' THEN 2 WHEN 'low' THEN 1 ELSE 0 END", 'DESC'],
  rating_desc: ['coalesce(authorRating, -1)', 'DESC'],
} as const
export const listInput = z.strictObject({
  kind: z.enum(['idea', 'publication', 'all']).optional(), channel: z.enum(channels).optional(),
  topicId: id.optional(), format: z.enum(formats).optional(), decision: z.enum(decisions).optional(),
  productionStage: z.enum(stages).optional(), status: z.enum(statuses).optional(),
  date: z.iso.date().optional(), dateFrom: z.iso.date().optional(), dateTo: z.iso.date().optional(),
  search: z.string().trim().min(1).max(500).optional(), priority: z.enum(priorities).optional(),
  archived: z.boolean().optional(), ids: z.array(id).max(500).optional(),
  excludeDecisions: z.array(z.enum(decisions)).max(decisions.length).optional(),
  sort: z.enum(Object.keys(sorts) as (keyof typeof sorts)[]).optional(), ...page,
}).refine(f => !f.dateFrom || !f.dateTo || f.dateFrom <= f.dateTo, 'Начальная дата позже конечной')

const cursorSchema = z.tuple([z.string(), z.union([z.string(), z.number()]), id])
function pagination(filters: object, cursor?: string) {
  const scope = Bun.CryptoHasher.hash('sha256', JSON.stringify(filters), 'hex')
  const encode = (key: string | number, lastId: string) => Buffer.from(JSON.stringify([scope, key, lastId])).toString('base64url')
  if (!cursor) return { encode, after: null }
  try {
    const [context, key, lastId] = cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()))
    if (context === scope && cursor === encode(key, lastId)) return { encode, after: { key, lastId } }
  } catch {
    // Never return parser errors or cursor contents to the caller.
  }
  fail('INVALID_ARGUMENT', 'Некорректный курсор или изменились условия поиска')
}

export function listCards(db: Database, { limit = 50, cursor, sort = 'created_desc', ...filters }: z.infer<typeof listInput>) {
  const [key, order] = sorts[sort]
  const { encode, after } = pagination({ sort, ...filters }, cursor)
  const where = [filters.archived ? 'archivedAt IS NOT NULL' : 'archivedAt IS NULL']
  const args: (string | number)[] = []
  if (filters.kind === 'idea') where.push('date IS NULL')
  if (filters.kind === 'publication') where.push('date IS NOT NULL')
  for (const field of ['channel', 'topicId', 'format', 'decision', 'productionStage', 'status', 'priority', 'date'] as const) {
    const value = filters[field]
    if (value !== undefined) {
      where.push(`${field} = ?`)
      args.push(value)
    }
  }
  if (filters.dateFrom) { where.push('date >= ?'); args.push(filters.dateFrom) }
  if (filters.dateTo) { where.push('date <= ?'); args.push(filters.dateTo) }
  if (filters.ids) {
    where.push('id IN (SELECT value FROM json_each(?))')
    args.push(JSON.stringify(filters.ids))
  }
  if (filters.excludeDecisions?.length) {
    where.push('(decision IS NULL OR decision NOT IN (SELECT value FROM json_each(?)))')
    args.push(JSON.stringify(filters.excludeDecisions))
  }
  if (filters.search) {
    const fields = ['title', 'notes', 'hook', 'premise', 'script']
    where.push(`(${fields.map(field => `instr(fold(${field}), ?)`).join(' OR ')}
      OR EXISTS (SELECT 1 FROM json_each(items.tags) WHERE instr(fold(value), ?))
      OR EXISTS (SELECT 1 FROM item_comments WHERE itemId = items.id AND instr(fold(body), ?)))`)
    args.push(...Array(fields.length + 2).fill(filters.search.toLowerCase()))
  }
  if (after) {
    if (typeof after.key !== (sort === 'priority_desc' || sort === 'rating_desc' ? 'number' : 'string')) {
      fail('INVALID_ARGUMENT', 'Некорректный ключ сортировки')
    }
    where.push(`(${key}, id) ${order === 'DESC' ? '<' : '>'} (?, ?)`)
    args.push(after.key, after.lastId)
  }
  const rows = db.query<SummaryRow & { sortKey: string | number }, (string | number)[]>(
    `SELECT ${summaryColumns}, ${key} AS sortKey FROM items WHERE ${where.join(' AND ')}
     ORDER BY sortKey ${order}, id ${order} LIMIT ?`).all(...args, limit + 1)
  const last = rows[limit - 1]
  return {
    items: rows.slice(0, limit).map(({ sortKey, ...row }): Summary => ({ ...row, tags: JSON.parse(row.tags) })),
    nextCursor: rows.length > limit ? encode(last.sortKey, last.id) : null,
  }
}

export const commentColumns = `item_comments.*,
  (SELECT undoneAt FROM item_reviews WHERE commentId = item_comments.id) AS withdrawnAt`

export function listComments(db: Database, itemId: string, limit = 50, cursor?: string) {
  const { encode, after } = pagination({ itemId }, cursor)
  const args: (string | number)[] = [itemId]
  if (after) {
    if (typeof after.key !== 'string') fail('INVALID_ARGUMENT', 'Некорректный курсор комментариев')
    args.push(after.key, after.lastId)
  }
  const comments = db.query<ItemComment, (string | number)[]>(`SELECT ${commentColumns} FROM item_comments WHERE itemId = ?
    ${after ? 'AND (createdAt, id) < (?, ?)' : ''} ORDER BY createdAt DESC, id DESC LIMIT ?`).all(...args, limit + 1)
  const last = comments[limit - 1]
  return { comments: comments.slice(0, limit), nextCursor: comments.length > limit ? encode(last.createdAt, last.id) : null }
}
