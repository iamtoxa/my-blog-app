import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { Card, CardSummary, ItemComment, ItemEvent } from '@blog/shared'
import { core } from '../src/core'
import { safeError } from '../src/domain'
import { ownerReview, reviewInputs } from '../src/review'
import { openStore, type Store } from '../src/store'

let store: Store
beforeEach(() => { store = openStore(':memory:') })
afterEach(() => store.close())

const idea = (extra: Partial<Card> = {}) => store.insert({ title: 'Идея', channel: 'blog', ...extra }, 'producer')
const base = { expectedRevision: 1, idempotencyKey: 'review:1', action: 'work' }
const cancel = { expectedRevision: 2, idempotencyKey: 'undo:1' }
type Result = { item: Card; action: string; reviewId: string; commentId: string | null }
type Page = { items: CardSummary[]; nextCursor: string | null; remainingCount: number; deferredCount: number }
function call<T>(name: keyof typeof reviewInputs, input: unknown, itemId?: string, reviewId?: string) {
  const response = ownerReview(store, name, itemId, reviewId, input)
  expect(response.status).toBe(200)
  expect(response.headers.get('cache-control')).toBe('no-store')
  return response.json() as Promise<T>
}
const queue = (input = {}) => call<Page>('queue', input)
const apply = (id: string, extra = {}) => call<Result>('apply', { ...base, ...extra }, id)
const undo = (result: Result, extra = {}) => call<Result>('undo', { ...cancel, ...extra }, result.item.id, result.reviewId)
function detail(id: string) {
  return core.get_item_v2.run(store, { id }, 'producer') as { item: Card; comments: ItemComment[]; events: ItemEvent[] }
}
function invalid(run: () => unknown) {
  try { run() } catch (error) {
    expect(safeError(error).status).toBe(400)
    return
  }
  throw new Error('Expected invalid argument')
}
const conflict = (revision?: number) => expect.objectContaining({ code: 'CONFLICT', ...(revision ? { currentRevision: revision } : {}) })

test('strict inputs reject path fields, spoofing, bad keys, limits, revisions, ratings and cursors', () => {
  const { id } = idea()
  expect(reviewInputs.queue.parse({})).toEqual({ mode: 'new', limit: 10 })
  expect(reviewInputs.queue.parse({ limit: 100 }).limit).toBe(100)
  for (const input of [{ limit: 0 }, { limit: 101 }, { limit: 1.5 }, { mode: 'all' }, { cursor: '?' }, { itemId: id }]) {
    invalid(() => queue(input))
  }
  for (const extra of [{ rating: 11 }, { rating: -1 }, { rating: 1.5 }, { rating: '0' }, { action: 'approved' },
    { comment: null }, { comment: 'x'.repeat(10001) }, { idempotencyKey: undefined }, { idempotencyKey: ' ' },
    { idempotencyKey: 'a\nb' }, { expectedRevision: 0 }, { expectedRevision: undefined }, { source: 'owner' },
    { authorKind: 'owner' }, { changes: {} }, { decisionReason: 'x' }, { id }, { itemId: id }, { reviewId: id }]) {
    invalid(() => apply(id, extra))
  }
  for (const extra of [{ action: 'work' }, { rating: 0 }, { itemId: id }, { reviewId: id }, { idempotencyKey: '' }]) {
    invalid(() => call('undo', { ...cancel, ...extra }, id, id))
  }
  invalid(() => apply('not-an-id'))
  expect(() => apply(crypto.randomUUID())).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }))
  expect(store.read(id).revision).toBe(1)
})

test('queue and apply share eligibility; counts exclude inactive items in both modes', async () => {
  const legacy = idea({ origin: 'legacy', tags: ['Тема'], script: 'Не загружать' })
  const later = idea({ decision: 'deferred', productionStage: 'idea' })
  const blocked: Partial<Card>[] = [
    { decision: 'approved' }, { decision: 'rejected' }, { productionStage: 'script' }, { productionStage: 'ready' },
    { decision: 'deferred', productionStage: 'shooting' }, { archivedAt: new Date().toISOString() },
    { date: '2027-01-02', status: 'draft' }, { date: '2027-01-02', status: 'planned' },
    { date: '2027-01-02', status: 'published', publishedAt: '2027-01-02T00:00:00Z' },
  ]
  for (const fields of blocked) expect(() => apply(idea(fields).id)).toThrow(conflict(1))
  const fact = idea()
  store.db.query('UPDATE items SET publishedAt = ? WHERE id = ?').run(fact.createdAt, fact.id)
  expect(() => apply(fact.id)).toThrow(conflict(1))
  const page = await queue()
  expect(page).toMatchObject({ remainingCount: 1, deferredCount: 1, nextCursor: null,
    items: [{ id: legacy.id, tags: ['Тема'], decision: null, productionStage: null }] })
  for (const key of ['script', 'references', 'shotPlan', 'caption']) expect(page.items[0]).not.toHaveProperty(key)
  expect(await queue({ mode: 'deferred' })).toMatchObject({ remainingCount: 1, deferredCount: 1, items: [{ id: later.id }] })
  await apply(later.id, { action: 'approve' })
  expect(await queue({ mode: 'deferred' })).toEqual({ remainingCount: 0, deferredCount: 0, items: [], nextCursor: null })
})

test('keyset order uses priority, age and ID, not text, rating or the presence of the cursor row', async () => {
  const low = idea({ priority: 'low' })
  const urgent = idea({ priority: 'urgent', decision: 'develop' })
  const high = idea({ priority: 'high', productionStage: 'idea', decision: 'new' })
  const oldest = store.insert({ title: 'Автор', channel: 'vk', priority: 'normal' }, 'owner')
  const tied = Array.from({ length: 10 }, (_, n) => idea({ priority: n % 2 ? 'normal' : null }).id).sort()
  store.db.run("UPDATE items SET createdAt = '2027-01-02T00:00:00.000Z'")
  store.db.query('UPDATE items SET createdAt = ? WHERE id = ?').run('2027-01-01T00:00:00.000Z', oldest.id)
  const first = await queue()
  expect(first.items.map(item => item.id)).toEqual([urgent.id, high.id, oldest.id, ...tied.slice(0, 7)])
  expect(first.remainingCount).toBe(14)
  const cursor = first.nextCursor
  invalid(() => queue({ cursor, mode: 'deferred' }))
  invalid(() => queue({ cursor: cursor + '!' }))
  await apply(tied[6])
  store.patch(tied[7], { title: 'Правка', authorRating: 10 }, 1, 'producer')
  const second = await queue({ cursor, limit: 100 })
  expect(second.items.map(item => item.id)).toEqual([...tied.slice(7), low.id])
  expect(second).toMatchObject({ remainingCount: 13, deferredCount: 0, nextCursor: null })
})

test('reject, approve and defer preserve stage, existing reason and omitted rating; null explicitly clears', async () => {
  for (const [action, decision] of [['reject', 'rejected'], ['approve', 'approved'], ['defer', 'deferred']] as const) {
    const card = idea({ productionStage: 'idea', decision: 'develop', authorRating: 7, decisionReason: 'Причина', priority: 'low' })
    const result = await apply(card.id, { action, idempotencyKey: action, comment: ' \n ', ...(action === 'reject' ? { rating: null } : {}) })
    expect(result).toEqual({ action: 'applied', reviewId: expect.any(String), commentId: null,
      item: { ...card, revision: 2, updatedAt: expect.any(String), decision, authorRating: action === 'reject' ? null : 7 } })
    expect((await undo(result, { idempotencyKey: 'undo:' + action })).item).toEqual({ ...card, revision: 3, updatedAt: expect.any(String) })
    expect(detail(card.id).comments).toEqual([])
  }
})

test('work and undo each consume one revision; feedback is withdrawn in both producer reads, not deleted', async () => {
  const card = idea({ script: 'Текст', decisionReason: 'Старая причина', externalPlatform: 'blog', externalMediaId: 'ref' })
  const comment = 'Я'.repeat(3999) + '🚀\n' + 'э'.repeat(5998)
  const result = await apply(card.id, { comment, rating: 0 })
  expect(result.item).toEqual({ ...card, decision: 'approved', productionStage: 'script', authorRating: 0,
    decisionReason: 'Я'.repeat(3999), revision: 2, updatedAt: expect.any(String) })
  const applied = detail(card.id)
  expect(applied.comments).toMatchObject([{ id: result.commentId, body: comment, kind: 'feedback', authorKind: 'owner', createdAt: expect.any(String) }])
  expect(applied.events.slice(0, 4).map(e => e.field).sort()).toEqual(['authorRating', 'decision', 'decisionReason', 'productionStage'])
  core.append_item_comment.run(store, { itemId: card.id, body: 'Другой' }, 'producer')
  const reversed = await undo(result)
  expect(reversed).toEqual({ ...result, action: 'undone', item: { ...card, revision: 3, updatedAt: expect.any(String) } })
  expect(await undo(result)).toEqual({ ...reversed, action: 'unchanged' })
  const history = detail(card.id)
  expect(history.events.slice(4)).toEqual(applied.events)
  for (const event of applied.events.slice(0, 4)) {
    expect(event.source).toBe('owner')
    expect(history.events.slice(0, 4)).toContainEqual(expect.objectContaining({ field: event.field,
      source: 'owner', oldValue: event.newValue, newValue: event.oldValue }))
  }
  expect(history.comments).toHaveLength(3)
  expect(history.comments).toContainEqual(expect.objectContaining({ ...applied.comments[0], withdrawnAt: reversed.item.updatedAt }))
  expect(history.comments).toContainEqual(expect.objectContaining({ kind: 'note', authorKind: 'owner',
    body: `Комментарий из отменённого разбора: ${result.commentId}` }))
  expect(history.comments).toContainEqual(expect.objectContaining({ body: 'Другой', authorKind: 'producer', withdrawnAt: null }))
  expect(core.list_item_comments.run(store, { itemId: card.id }, 'producer')).toEqual({ comments: history.comments, nextCursor: null })
  expect((await queue()).remainingCount).toBe(1)
})

test('one key space across items and operations; exact retries precede revision checks', async () => {
  const card = idea(), other = idea()
  const data = { rating: 10, comment: 'Точно!' }
  const result = await apply(card.id, data)
  expect(result.item.authorRating).toBe(10)
  expect(await apply(card.id, { comment: data.comment, rating: 10 })).toEqual({ ...result, action: 'unchanged' })
  expect(detail(card.id).comments).toHaveLength(1)
  expect(detail(card.id).events).toHaveLength(4)
  expect(() => apply(card.id, { ...data, rating: 9 })).toThrow(conflict())
  expect(() => apply(other.id, data)).toThrow(conflict())
  expect(() => undo(result, { idempotencyKey: base.idempotencyKey })).toThrow(conflict())
  expect(() => call('undo', cancel, other.id, result.reviewId)).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }))
  const reversed = await undo(result)
  expect(() => undo(result, { idempotencyKey: 'another', expectedRevision: 3 })).toThrow(conflict(3))
  expect(() => apply(other.id, { idempotencyKey: cancel.idempotencyKey })).toThrow(conflict())
  expect(await apply(card.id, data)).toEqual({ ...reversed, action: 'unchanged' })
  expect(detail(card.id).comments).toHaveLength(2)
})

test('re-defer and its undo invalidate stale writes even without a single field event', async () => {
  const card = idea({ decision: 'deferred', authorRating: 10 })
  const events = detail(card.id).events
  const first = await apply(card.id, { action: 'defer', rating: 10 })
  expect(first.item.revision).toBe(2)
  expect(() => apply(card.id, { action: 'approve', idempotencyKey: 'other' })).toThrow(conflict(2))
  const second = await apply(card.id, { action: 'defer', expectedRevision: 2, idempotencyKey: 'other' })
  expect(() => undo(first, { expectedRevision: 3 })).toThrow(conflict(3))
  expect((await undo(second, { expectedRevision: 3 })).item.revision).toBe(4)
  expect(() => undo(first, { expectedRevision: 4, idempotencyKey: 'older' })).toThrow(conflict(4))
  expect(detail(card.id).events).toEqual(events)
  expect(store.patch(card.id, { decision: 'deferred' }, 4, 'owner').revision).toBe(4)
})

test('later edits, archive or publication prevent undo even when the caller sends the newest revision', async () => {
  const changes: Partial<Card>[] = [{ title: 'Правка' }, { archivedAt: new Date().toISOString() },
    { date: '2027-01-01', status: 'published', publishedAt: '2027-01-01T00:00:00Z' }]
  for (const fields of changes) {
    const { id } = idea()
    const result = await apply(id, { idempotencyKey: id, comment: 'Оставить' })
    const edited = store.patch(id, fields, 2, 'owner')
    expect(() => undo(result)).toThrow(conflict(3))
    expect(() => undo(result, { expectedRevision: 3 })).toThrow(conflict(3))
    expect(store.read(id)).toEqual(edited)
    expect(detail(id).comments).toMatchObject([{ body: 'Оставить', withdrawnAt: null }])
  }
})

test('failures after patch, feedback and undo note roll back events, history and keys, allowing retry', async () => {
  const card = idea()
  const { db } = store
  const snapshot = () => ['items', 'item_comments', 'item_events', 'item_reviews', 'request_keys'].map(table => db.query(`SELECT * FROM ${table}`).all())
  const before = snapshot()
  for (const table of ['item_comments', 'item_reviews']) {
    db.run(`CREATE TRIGGER stop BEFORE INSERT ON ${table} BEGIN SELECT RAISE(ABORT, 'stop'); END`)
    expect(() => apply(card.id, { comment: 'Тест', rating: 0 })).toThrow(/stop/)
    expect(snapshot()).toEqual(before)
    db.run('DROP TRIGGER stop')
  }
  const result = await apply(card.id, { comment: 'Тест', rating: 0 })
  const applied = snapshot()
  db.run("CREATE TRIGGER stop BEFORE INSERT ON request_keys BEGIN SELECT RAISE(ABORT, 'stop'); END")
  expect(() => undo(result)).toThrow(/stop/)
  expect(snapshot()).toEqual(applied)
  db.run('DROP TRIGGER stop')
  expect((await undo(result)).action).toBe('undone')
  expect(store.remove(card.id)).toBe(true)
})
