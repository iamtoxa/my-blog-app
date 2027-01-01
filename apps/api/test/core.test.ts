import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { Card, ItemComment, ItemEvent, Topic } from '@blog/shared'
import { core } from '../src/core'
import type { Actor } from '../src/domain'
import { openStore, type Store } from '../src/store'

let store: Store
beforeEach(() => { store = openStore(':memory:') })
afterEach(() => store.close())

const idea = { title: 'Идея', channel: 'instagram' } as const
const slot = { date: '2027-01-03', time: '10:00', status: 'planned' } as const
const instant = '2027-01-03T07:00:00.000Z'
const published = { ...slot, status: 'published', publishedAt: instant } as const

function run(name: keyof typeof core, input: object, actor: Actor = 'owner') {
  return store.db.transaction(() => core[name].run(store, input, actor)).immediate()
}
function create(fields: object = {}, actor: Actor = 'owner') {
  return (run('create_item_v2', { ...idea, ...fields }, actor) as { item: Card }).item
}
function get(id: string) {
  return run('get_item_v2', { id }) as { item: Card; comments: ItemComment[]; events: ItemEvent[] }
}
function list(input: object = {}) {
  return run('list_items_v2', input) as { items: Pick<Card, 'id' | 'title' | 'authorRating'>[]; nextCursor: string | null }
}
function ref(item: Card) { return { id: item.id, expectedRevision: item.revision } }
function patch(item: Card, changes: object) {
  return (run('update_item_v2', { ...ref(item), changes }) as { item: Card }).item
}

test('V1 round-trip preserves all editorial fields and comment history; stale V2 cannot overwrite V1', () => {
  const item = create({ notes: 'Исходный текст', script: 'Сценарий', productionStage: 'ready', tags: ['Дом'],
    shotPlan: [{ description: 'Панорама', position: 1 }],
    references: [{ kind: 'source', label: 'Источник', url: 'https://example.org/' }],
  }, 'producer')
  expect(item).toMatchObject({ origin: 'producer', revision: 1, date: null, status: 'draft' })
  expect(item.shotPlan[0]).toMatchObject({ id: expect.any(String), audioOrLine: null, durationSec: null, notes: null })
  expect(item.references[0].id).toBeString()
  run('append_item_comment', { itemId: item.id, body: 'Отдельно' }, 'producer')
  expect(store.read(item.id)).toEqual(item)
  const v1 = { ...idea, id: item.id, createdAt: item.createdAt, notes: item.notes, date: null, time: null, status: 'draft' } as const
  expect(store.list()).toEqual([v1])
  expect(store.update(item.id, slot, 'idea')).toEqual({ ...v1, ...slot })
  expect(store.update(item.id, { date: null, time: null, status: 'draft', notes: 'Новый текст' }, 'publication'))
    .toEqual({ ...v1, notes: 'Новый текст' })
  expect(() => patch(item, { notes: 'Устаревший текст' })).toThrow(expect.objectContaining({ code: 'CONFLICT', currentRevision: 3 }))
  const detail = get(item.id)
  expect(detail.item).toEqual({ ...item, revision: 3, notes: 'Новый текст', updatedAt: expect.any(String) })
  expect(detail.comments).toMatchObject([{ authorKind: 'producer', body: 'Отдельно', kind: 'note' }])
  expect(detail.events.some(e => e.field === 'date' && e.newValue === null)).toBe(true)
  expect(patch(detail.item, { references: item.references, shotPlan: item.shotPlan })).toEqual(detail.item)
})

test('decisions, stage and calendar are independent; events and revision roll back together', () => {
  const item = create()
  run('set_item_decision', { ...ref(item), decision: 'deferred', rating: 0, reason: 'Не сейчас' })
  run('set_production_stage', { ...ref(store.read(item.id)), stage: 'editing' }, 'producer')
  const before = get(item.id)
  expect(before.item).toMatchObject({ decision: 'deferred', decisionReason: 'Не сейчас', authorRating: 0,
    date: null, status: 'draft', productionStage: 'editing', revision: 3 })
  expect(before.events).toContainEqual(expect.objectContaining({ field: 'productionStage', oldValue: null, newValue: 'editing', source: 'producer' }))
  store.db.run(`CREATE TRIGGER reject_event BEFORE INSERT ON item_events BEGIN SELECT RAISE(ABORT, 'event failure'); END`)
  expect(() => patch(before.item, { decision: 'approved', notes: 'Нельзя сохранить частично' })).toThrow()
  expect(get(item.id)).toEqual(before)
})

test('publishing requires a dated fact; V1 cannot undo it; only confirmed owner correction clears it', () => {
  const item = create({ ...slot, productionStage: 'ready' })
  expect(() => patch(item, { status: 'published' })).toThrow()
  expect(() => run('set_production_stage', { ...ref(item), stage: 'published' })).toThrow()
  const fact = patch(item, { status: 'published', publishedAt: instant })
  expect(fact.productionStage).toBe('published')
  expect(() => store.update(item.id, { date: null, time: null, status: 'draft' })).toThrow()
  expect(() => store.update(item.id, { status: 'planned' })).toThrow()
  expect(() => patch(fact, { publishedAt: null })).toThrow()
  expect(() => patch(fact, { ...slot, productionStage: null, publishedAt: null })).toThrow()
  expect(() => run('correct_publication', ref(fact))).toThrow()
  const input = { ...ref(fact), confirm: true }
  expect(() => run('correct_publication', input, 'producer')).toThrow()
  expect(store.read(item.id)).toEqual(fact)
  run('correct_publication', input)
  const detail = get(item.id)
  expect(detail.item).toMatchObject({ ...slot, productionStage: null, publishedAt: null, revision: 3 })
  expect(detail.events).toContainEqual(expect.objectContaining({ field: 'publishedAt', oldValue: instant, newValue: null, source: 'owner' }))
  const old = store.create({ ...idea, ...slot, status: 'published', notes: '' })
  expect(store.read(old.id)).toMatchObject({ productionStage: 'published', publishedAt: null })
})

test('server fields, invalid nested values and inconsistent calendar state are rejected before writes', () => {
  const shot = { description: 'Кадр', position: 1 }
  for (const fields of [
    { id: crypto.randomUUID() }, { origin: 'import' }, { revision: 3 }, { externalMediaId: '123' }, { archivedAt: instant },
    { title: ' ' }, { notes: null }, { notes: 'a'.repeat(10001) }, { date: '2027-02-29' }, { time: '09:00' },
    { productionStage: 'published' }, { publishedAt: instant }, { ...published, publishedAt: '2027-01-03T10:00:00+03:00' },
    { tags: ['Ёж', 'ёж'] }, { tags: Array.from({ length: 16 }, (_, i) => String(i)) }, { shotPlan: [shot, shot] },
    { shotPlan: [{ ...shot, id: crypto.randomUUID() }] }, { references: [{ kind: 'other', label: 'X', url: 'javascript:alert(1)' }] },
    { permalink: 'file:///test' }, { authorRating: 11 }, { effortMinutes: 0.5 }, { estimatedDurationSec: 0 },
    { script: 'a'.repeat(30001) }, { hook: 'a'.repeat(501) }, { topicId: crypto.randomUUID() },
  ]) expect(() => create(fields)).toThrow()
  expect(store.list()).toEqual([])
  const item = create({ hook: ' ', script: 'Текст', effortMinutes: 0, permalink: 'https://example.org/a?utm_source=x#y' })
  expect(item).toMatchObject({ hook: null, effortMinutes: 0, permalink: 'https://example.org/a' })
  for (const changes of [{}, { updatedAt: instant }, { origin: 'producer' }, { tags: null }, { channel: null }]) {
    expect(() => patch(item, changes)).toThrow()
  }
  expect(patch(item, { script: null })).toMatchObject({ script: null, revision: 2 })
  expect(() => run('append_item_comment', { itemId: item.id, body: 'hello', authorKind: 'system' })).toThrow()
  expect(() => run('append_item_comment', { itemId: item.id, body: '  ' })).toThrow()
})

test('topic archive keeps existing links; item archive is reversible, excluded from V1 and active V2', () => {
  expect((run('list_topics', {}) as { topics: Topic[] }).topics).toHaveLength(4)
  const { topic } = run('upsert_topic', { name: 'Студия', description: 'Свет', color: '#334455' }) as { topic: Topic }
  const item = create({ topicId: topic.id })
  run('upsert_topic', { id: topic.id, archived: true })
  expect((run('list_topics', {}) as { topics: Topic[] }).topics).toHaveLength(4)
  expect((run('list_topics', { includeArchived: true }) as { topics: Topic[] }).topics).toContainEqual({ ...topic, archivedAt: expect.any(String) })
  expect(() => create({ topicId: topic.id })).toThrow()
  expect(() => run('archive_item', ref(item), 'producer')).toThrow()
  run('archive_item', ref(item))
  expect(store.get(item.id)).toBeNull()
  expect(store.remove(item.id)).toBe(false)
  expect(list().items).toHaveLength(0)
  expect(list({ archived: true, topicId: topic.id }).items).toHaveLength(1)
  run('restore_item', ref(store.read(item.id)))
  expect(store.read(item.id)).toMatchObject({ topicId: topic.id, archivedAt: null, revision: 3 })
  expect(() => store.read(crypto.randomUUID())).toThrow(expect.objectContaining({ code: 'NOT_FOUND' }))
})

test('settings are partial and validated; slot, rest and weekly warnings do not move or block dates', () => {
  const defaults = store.settings()
  expect(defaults).toMatchObject({ timezone: 'Europe/Moscow', officialStartDate: '2026-12-28', weeklyTarget: 6, restWeekdays: [7] })
  for (const changes of [{ timezone: 'Mars/Hill' }, { weeklyTarget: -1 }, { restWeekdays: [0] }, { restWeekdays: [7, 7] }, {}]) {
    expect(() => run('update_blog_settings', { changes })).toThrow()
  }
  run('update_blog_settings', { changes: { weeklyTarget: 1 } })
  expect(run('get_blog_settings', {})).toEqual({ settings: { ...defaults, weeklyTarget: 1 } })
  const first = create(slot)
  const result = run('create_item_v2', { ...idea, ...slot }) as { warnings: string[] }
  expect(result.warnings).toHaveLength(3)
  expect(store.read(first.id)).toEqual(first)
})

test('AND filters and literal case-insensitive search include comments; summaries omit heavy data', () => {
  const item = create({ ...slot, notes: 'Съёмка', tags: ['КоТ'], hook: 'Крюк', premise: 'Тема', script: 'Secret',
    format: 'reel', priority: 'high', productionStage: 'shooting', caption: 'Тест' })
  run('append_item_comment', { itemId: item.id, body: '100%_ДОМ' })
  create({ ...slot, decision: 'rejected' })
  create()
  for (const search of ['сЪЁмка', 'кот', 'крюк', 'тема', 'SECRET', '%_дом']) {
    expect(list({ search }).items.map(row => row.id)).toEqual([item.id])
  }
  const filters = { kind: 'publication', channel: 'instagram', status: 'planned', priority: 'high', format: 'reel',
    productionStage: 'shooting', dateFrom: slot.date, dateTo: slot.date, ids: [item.id], search: 'идея' }
  const { script, shotPlan, references, caption, ...summary } = item
  expect(list(filters).items).toEqual([summary])
  expect(list({ ...filters, date: '2027-01-02' }).items).toEqual([])
  expect(list({ date: slot.date, excludeDecisions: ['rejected'] }).items).toEqual([summary])
  expect(list({ ids: [] }).items).toEqual([])
  expect(list({ search: "' OR 1=1 --" }).items).toEqual([])
  expect(() => list({ sort: 'id; DROP TABLE items' })).toThrow()
  expect(() => list({ limit: 101 })).toThrow()
  expect(() => list({ dateFrom: '2027-01-02', dateTo: '2027-01-01' })).toThrow()
})

test('keyset pages handle ties, nulls, zero and changed filters for every order and comments', () => {
  const item = create()
  create({ ...slot, authorRating: 0, priority: 'low' })
  create({ ...slot, authorRating: 7, priority: 'urgent' })
  create({ ...slot, authorRating: 7, priority: 'urgent' })
  store.db.run("UPDATE items SET updatedAt = '2027-01-01T00:00:00.000Z', createdAt = '2027-01-01T00:00:00.000Z'")
  expect(list({ sort: 'rating_desc' }).items.map(row => row.authorRating)).toEqual([7, 7, 0, null])
  for (const sort of ['created_desc', 'updated_desc', 'date_asc', 'date_desc', 'priority_desc', 'rating_desc']) {
    const all = list({ sort }).items.map(row => row.id)
    let cursor: string | null = null
    for (const id of all) {
      const page = list({ sort, limit: 1, ...(cursor && { cursor }) })
      expect(page.items.map(row => row.id)).toEqual([id])
      cursor = page.nextCursor
    }
    expect(cursor).toBeNull()
    expect(new Set(all).size).toBe(4)
  }
  const cursor = list({ limit: 1 }).nextCursor
  expect(() => list({ kind: 'idea', cursor })).toThrow()
  expect(() => list({ cursor: 'invalid' })).toThrow()
  for (const body of ['A', 'B', 'C']) run('append_item_comment', { itemId: item.id, body })
  const first = run('list_item_comments', { itemId: item.id, limit: 2 }) as { comments: ItemComment[]; nextCursor: string }
  const second = run('list_item_comments', { itemId: item.id, cursor: first.nextCursor }) as { comments: ItemComment[]; nextCursor: null }
  expect([...first.comments, ...second.comments]).toEqual(get(item.id).comments)
  expect(second.nextCursor).toBeNull()
})

test('internal import preserves external IDs as opaque strings and enforces the composite identity', () => {
  const input = { ...idea, ...published, origin: 'import', externalPlatform: 'instagram', externalAccountId: 'opaque',
    externalMediaId: '90071992547409939999', externalAccountHandle: '@account', importedAt: instant } as const
  const add = store.db.transaction(() => store.insert(input, 'system')).immediate
  const item = add()
  expect(store.read(item.id)).toEqual(item)
  expect(() => add()).toThrow(expect.objectContaining({ code: 'CONFLICT' }))
  store.update(item.id, { notes: 'Изменено в V1' })
  expect(store.read(item.id)).toMatchObject({ ...input, revision: 2, notes: 'Изменено в V1' })
})
