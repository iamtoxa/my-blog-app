import { reviewActions, reviewModes, type Card, type ReviewPage } from '@blog/shared'
import { z } from 'zod'
import { appendComment } from './core'
import { page, summaryColumns, type SummaryRow } from './core-queries'
import { commentBody, rating, reasonLimit, requestKey } from './core-validation'
import { fail, once } from './domain'
import { reviewDecision, reviewIdea, reviewPriority } from './review-schema'
import type { Store } from './store'
import { id } from './validation'

const mode = z.enum(reviewModes)
const mutation = { expectedRevision: z.int().positive(), idempotencyKey: requestKey }
export const reviewInputs = {
  queue: z.strictObject({ mode: mode.default('new'), limit: page.limit.unwrap().default(10), cursor: page.cursor }),
  apply: z.strictObject({
    ...mutation, action: z.enum(reviewActions),
    rating: rating.optional(), comment: commentBody.optional(),
  }),
  undo: z.strictObject(mutation),
}

const cursorSchema = z.tuple([mode, z.int().min(0).max(3), z.string().min(1), id])
function encode(key: z.infer<typeof cursorSchema>) {
  return Buffer.from(JSON.stringify(key)).toString('base64url')
}
function decode(cursor: string, mode: string) {
  try {
    const key = cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()))
    if (key[0] === mode && encode(key) === cursor) return key
  } catch {
    // Do not expose cursor contents or parser errors.
  }
  fail('INVALID_ARGUMENT', 'Некорректный курсор или изменился режим разбора')
}

function queue({ db }: Store, { mode, limit, cursor }: z.infer<typeof reviewInputs.queue>): ReviewPage {
  const after = cursor && decode(cursor, mode)
  const counts = db.query<{ remainingCount: number; deferredCount: number }, []>(`SELECT
    count(*) FILTER (WHERE ${reviewDecision[mode]}) AS remainingCount,
    count(*) FILTER (WHERE ${reviewDecision.deferred}) AS deferredCount FROM items WHERE ${reviewIdea}`).get()!
  const rows = db.query<SummaryRow & { rank: number }, (string | number)[]>(`SELECT ${summaryColumns}, ${reviewPriority} AS rank
    FROM items WHERE ${reviewIdea} AND ${reviewDecision[mode]}
    ${after ? `AND (${reviewPriority}, createdAt, id) > (?, ?, ?)` : ''}
    ORDER BY rank, createdAt, id LIMIT ?`).all(...(after ? after.slice(1) : []), limit + 1)
  const last = rows[limit - 1]
  return {
    items: rows.slice(0, limit).map(({ rank, ...row }) => ({ ...row, tags: JSON.parse(row.tags) })),
    nextCursor: rows.length > limit ? encode([mode, last.rank, last.createdAt, last.id]) : null,
    ...counts,
  }
}

function values({ decision, productionStage, authorRating, decisionReason }: Card) {
  return { decision, productionStage, authorRating, decisionReason }
}
const decisions = { reject: 'rejected', approve: 'approved', defer: 'deferred', work: 'approved' } as const
function apply(store: Store, current: Card, input: z.infer<typeof reviewInputs.apply>) {
  const { action, rating, comment, expectedRevision, idempotencyKey } = input
  const eligible = store.db.query(`SELECT 1 FROM items WHERE id = ? AND ${reviewIdea}
    AND (${reviewDecision.new} OR ${reviewDecision.deferred})`).get(current.id)
  if (!eligible) fail('CONFLICT', 'Карточка больше не доступна для разбора', current.revision)

  const changes: Partial<Card> = { decision: decisions[action] }
  if (action === 'work') changes.productionStage = 'script'
  if (rating !== undefined) changes.authorRating = rating
  const feedback = comment?.trim() ? comment : null
  if (feedback) {
    // The existing reason limit counts UTF-16 units. Never leave half of a surrogate pair.
    changes.decisionReason = feedback.slice(0, reasonLimit).replace(/[\uD800-\uDBFF]$/, '')
  }
  const item = store.patch(current.id, changes, expectedRevision, 'owner', 'review')
  const commentId = feedback ? appendComment(store, item.id, 'owner', feedback, 'feedback') : null
  const reviewId = crypto.randomUUID()
  store.db.query(`INSERT INTO item_reviews (id, itemId, actorKind, action, idempotencyKey, createdAt,
    beforeValues, afterValues, beforeRevision, afterRevision, commentId) VALUES (?, ?, 'owner', ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(reviewId, item.id, action, idempotencyKey, item.updatedAt, JSON.stringify(values(current)),
      JSON.stringify(values(item)), current.revision, item.revision, commentId)
  return { reviewId, commentId }
}

type Review = {
  beforeValues: string; afterValues: string; afterRevision: number; commentId: string | null; undoneAt: string | null
}
function undo(store: Store, current: Card, reviewId: string, input: z.infer<typeof reviewInputs.undo>) {
  const row = store.db.query<Review, [string, string]>(`SELECT beforeValues, afterValues, afterRevision, commentId, undoneAt
    FROM item_reviews WHERE id = ? AND itemId = ? AND actorKind = 'owner'`).get(reviewId, current.id)
  if (!row) fail('NOT_FOUND', 'Разбор не найден')
  if (row.undoneAt || current.revision !== row.afterRevision || current.revision !== input.expectedRevision ||
    current.archivedAt !== null || current.date !== null || current.time !== null || current.status !== 'draft' ||
    current.publishedAt !== null || !Bun.deepEquals(values(current), JSON.parse(row.afterValues))) {
    fail('CONFLICT', 'Карточка уже изменилась. Открыть детали', current.revision)
  }
  const before: ReturnType<typeof values> = JSON.parse(row.beforeValues)
  const changes = Object.fromEntries(Object.entries(before).filter(([field, value]) => current[field as keyof typeof before] !== value))
  const item = store.patch(current.id, changes, input.expectedRevision, 'owner', 'review')
  const noteId = row.commentId ? appendComment(store, item.id, 'owner',
    `Комментарий из отменённого разбора: ${row.commentId}`, 'note') : null
  store.db.query('UPDATE item_reviews SET undoneAt = ?, undoKey = ?, undoRevision = ?, noteId = ? WHERE id = ?')
    .run(item.updatedAt, input.idempotencyKey, item.revision, noteId, reviewId)
  return { reviewId, commentId: row.commentId }
}

type Command = z.infer<typeof reviewInputs.apply> | (z.infer<typeof reviewInputs.undo> & { reviewId: string })
function write(store: Store, itemId: string, input: Command) {
  const { value, repeated } = once(store, 'review:owner', input.idempotencyKey, { itemId, ...input }, () => {
    const current = store.read(itemId)
    return 'action' in input ? apply(store, current, input) : undo(store, current, input.reviewId, input)
  })
  return { ...value, item: store.read(itemId), action: repeated ? 'unchanged' : 'action' in input ? 'applied' : 'undone' }
}

export function ownerReview(store: Store, name: keyof typeof reviewInputs, itemId: string | undefined,
  reviewId: string | undefined, input: unknown): Response {
  const run = store.db.transaction(() => {
    if (name === 'queue') return queue(store, reviewInputs.queue.parse(input))
    if (name === 'apply') return write(store, id.parse(itemId), reviewInputs.apply.parse(input))
    return write(store, id.parse(itemId), { reviewId: id.parse(reviewId), ...reviewInputs.undo.parse(input) })
  })
  return Response.json(name === 'queue' ? run.deferred() : run.immediate(), { status: 200, headers: { 'cache-control': 'no-store' } })
}
