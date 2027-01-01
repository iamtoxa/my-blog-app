import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { Card } from '@blog/shared'
import { analytics, initAnalytics } from '../src/analytics'
import { openStore, type Store } from '../src/store'

let store: Store
beforeEach(() => {
  store = openStore(':memory:')
  initAnalytics(store.db)
})
afterEach(() => store.close())

const account = { platform: 'instagram', accountId: '000009007199254740993', accountHandle: 'author' }
const media = { ...account, mediaId: '99999999999999999999', permalink: 'https://instagram.com/p/ABC_123?igshid=abc#slide',
  format: 'carousel', publishedAt: '2026-12-27T21:15:00Z' }
const period = { platform: account.platform, accountId: account.accountId, dateFrom: '2026-12-28', dateTo: '2026-12-28', groupBy: 'format' }
const at = (hours: number, ms = 0) => new Date(Date.parse(media.publishedAt) + hours * 3600000 + ms).toISOString()
function run(name: keyof typeof analytics, input: object) {
  return analytics[name].run(store, input, 'owner')
}
function publish(fields = {}) {
  return run('upsert_published_media', { ...media, ...fields }) as { item: Card; action: string }
}
function legacy(notes: string) {
  return store.create({ channel: 'instagram', title: 'От автора', date: '2026-12-27', time: null, status: 'published', notes })
}
function capture(itemId: string, hours: number, fields = {}) {
  return run('upsert_publication_snapshot', { itemId, capturedAt: at(hours), source: 'manual', views: 0, ...fields })
}

test('one carousel, opaque IDs, MSK calendar, no author edits or revision bump on retry', () => {
  const { item, action } = publish({ idempotencyKey: 'import' })
  expect(action).toBe('created')
  expect(item).toMatchObject({ title: 'Карусель без подписи', format: 'carousel', externalMediaId: media.mediaId,
    externalAccountId: media.accountId, status: 'published', productionStage: 'published', origin: 'import',
    date: '2026-12-28', time: '00:15', permalink: 'https://www.instagram.com/p/ABC_123/' })
  const editorial = { title: 'Мой заголовок', hook: 'Привет', script: 'Сценарий', notes: 'Мои заметки', authorRating: 0 }
  const edited = store.patch(item.id, editorial, item.revision, 'owner')
  expect(publish()).toMatchObject({ action: 'unchanged', item: { ...editorial, revision: edited.revision } })
  expect(publish({ caption: 'Подпись', title: 'Другое' })).toMatchObject({ action: 'updated', item: { ...editorial, caption: 'Подпись' } })
  expect(publish({ idempotencyKey: 'import' })).toMatchObject({ action: 'unchanged', item: { caption: 'Подпись' } })
  expect(() => publish({ caption: 'Другое', idempotencyKey: 'import' })).toThrow()
  expect(store.list()).toHaveLength(1)
})

test('a producer reimport cannot undo a publication correction or rebind its URL', () => {
  const { item } = publish()
  const edited = store.patch(item.id, { permalink: 'https://instagram.com/p/ABC_123' }, item.revision, 'owner')
  expect(edited.permalink).toBe(item.permalink)
  expect(() => publish({ mediaId: '123' })).toThrow()
  expect(() => store.update(item.id, { channel: 'telegram' })).toThrow()
  const plan = store.correctPublication(item.id, edited.revision, 'owner')
  store.patch(item.id, { date: null, time: null, status: 'draft' }, plan.revision, 'owner')
  expect(() => analytics.upsert_published_media.run(store, media, 'producer')).toThrow()
  expect(store.read(item.id).date).toBeNull()
})

test('measurement history blocks hard deletion and reassignment to a different platform', () => {
  const item = store.insert({ title: 'Пост', channel: 'instagram', date: '2026-12-28', status: 'published', publishedAt: at(0) }, 'owner')
  capture(item.id, 24)
  expect(() => store.remove(item.id)).toThrow(expect.objectContaining({ code: 'CONFLICT' }))
  expect(() => store.update(item.id, { channel: 'telegram' })).toThrow()
  expect(store.read(item.id).channel).toBe('instagram')
})

test('canonical note fallback ignores lookalike domains, shortcode prefixes, ideas and unrelated queries', () => {
  const notes = 'Оригинал: [пост](http://www.instagram.com/p/ABC_123/?utm_source=blog)\nОставить как есть.'
  const item = legacy(notes)
  legacy('https://instagram.com.evil.example/p/ABC_123/ https://instagram.com/p/ABC_1234/')
  legacy('https://example.org/?url=https://instagram.com/p/ABC_123/')
  store.insert({ channel: 'instagram', title: 'Идея', notes }, 'owner')
  expect(publish()).toMatchObject({ action: 'updated', item: { id: item.id, notes, title: item.title, publishedAt: at(0) } })
  expect(publish().action).toBe('unchanged')
  expect(() => publish({ mediaId: 'unrelated' })).toThrow()
  expect(store.list()).toHaveLength(4)
})

test('ambiguous legacy links and conflicting targets fail atomically', () => {
  const a = legacy(media.permalink)
  const b = legacy(media.permalink)
  expect(() => publish()).toThrow()
  for (const id of [a.id, b.id]) expect(store.read(id)).toMatchObject({ externalMediaId: null, revision: 1 })
  const plan = () => store.insert({ channel: 'instagram', date: '2026-12-30', title: 'В плане', script: 'Текст' }, 'owner')
  const first = plan(), second = plan()
  const other = { permalink: 'https://instagram.com/reel/different/', targetItemId: first.id }
  expect(publish(other)).toMatchObject({ action: 'updated', item: { id: first.id, script: 'Текст' } })
  expect(publish(other).action).toBe('unchanged')
  expect(() => publish({ ...other, targetItemId: second.id })).toThrow()
  expect(store.read(second.id)).toEqual(second)
})

test('snapshot identity, replay aliases, independent sources and null versus zero survive reinitialization', () => {
  const { id } = publish().item
  const data = { avgWatchedPct: 123.5, isPossibleTrial: false, idempotencyKey: 'first' }
  const saved = capture(id, 24, data)
  expect(saved).toMatchObject({ action: 'created', snapshot: { checkpoint: 'h24', ageMinutes: 1440, views: 0,
    reach: null, shares: null, avgWatchedPct: 123.5, isPossibleTrial: false, publishedAt: at(0) } })
  initAnalytics(store.db)
  expect(capture(id, 24, data)).toEqual({ ...saved, action: 'unchanged' })
  expect(capture(id, 24, { ...data, idempotencyKey: 'alias', reach: null })).toEqual({ ...saved, action: 'unchanged' })
  expect(() => capture(id, 72, { idempotencyKey: 'alias' })).toThrow()
  expect(() => capture(id, 24, { views: 12 })).toThrow()
  expect(() => capture(id, 24, { ...data, views: 12 })).toThrow()
  capture(id, 24, { source: 'public', views: 8, idempotencyKey: 'first' })
  capture(id, 72)
  capture(id, 168)
  const history = run('list_publication_snapshots', { itemId: id, source: 'manual' })
  expect(history).toMatchObject({ snapshots: [{ checkpoint: 'd7' }, { checkpoint: 'h72' }, { checkpoint: 'h24', views: 0 }], nextCursor: null })
})

test('strict validation rejects forged derived fields, unconfirmed dates, bad IDs and invalid measurements', () => {
  for (const input of [{ mediaId: 123 }, { permalink: 'javascript:alert(1)' }, { publishedAt: '2027-01-02T00:00:00+03:00' },
    { publishedAt: '2027-02-29T00:00:00Z' }, { script: 'not editable' }]) expect(() => publish(input)).toThrow()
  expect(() => capture(legacy('Без ссылки').id, 24)).toThrow()
  const { id } = publish().item
  for (const fields of [{ ageMinutes: 1440 }, { views: -1 }, { shares: 0.1 }, { durationSec: 0 }, { skipRatePct: 101 },
    { nonFollowerReachPct: -1 }, { checkpoint: 'h72' }, { publishedAt: at(1) }, { capturedAt: at(-1) }, { views: null }]) {
    expect(() => capture(id, 24, fields)).toThrow()
  }
  expect(run('list_publication_snapshots', { itemId: id })).toEqual({ snapshots: [], nextCursor: null })
})

test('history seeks through tied timestamps with inclusive filters and rejects cursor reuse', () => {
  const { id } = publish().item
  capture(id, 24)
  capture(id, 24, { source: 'public' })
  capture(id, 72)
  const input = { itemId: id, capturedFrom: at(24), capturedTo: at(24), checkpoint: 'h24', limit: 1 }
  const list = (fields = {}) => run('list_publication_snapshots', { ...input, ...fields }) as {
    nextCursor: string | null; snapshots: { id: string }[]
  }
  const first = list()
  expect(first.nextCursor).toBeString()
  const second = list({ cursor: first.nextCursor })
  expect(second.nextCursor).toBeNull()
  expect(first.snapshots[0].id).not.toBe(second.snapshots[0].id)
  expect(() => list({ cursor: first.nextCursor, source: 'manual' })).toThrow()
  expect(() => list({ cursor: 'bad' })).toThrow()
})

test('window edges are inclusive to the millisecond; the due queue ignores future measurements and flags misses', () => {
  const { id } = publish().item
  const due = (hours: number, fields = {}) => run('list_due_checkpoints', { asOf: at(hours), horizonHours: 0, ...fields })
  expect(due(17)).toMatchObject({ due: [] })
  expect(due(18)).toMatchObject({ due: [{ itemId: id, dueAt: at(24), missed: false, overdueMinutes: 0 }] })
  expect(capture(id, 30, { capturedAt: at(30, 1) })).toMatchObject({ snapshot: { checkpoint: 'custom' } })
  expect(due(31)).toMatchObject({ due: [] })
  expect(due(31, { includeOverdue: true })).toMatchObject({ due: [{ checkpoint: 'h24', missed: true, overdueMinutes: 420 }] })
  expect(capture(id, 30)).toMatchObject({ snapshot: { checkpoint: 'h24' } })
  expect(due(29)).toMatchObject({ due: [{ checkpoint: 'h24', overdueMinutes: 300 }] })
  expect(due(31, { includeOverdue: true })).toMatchObject({ due: [] })
  expect(capture(id, 60)).toMatchObject({ snapshot: { checkpoint: 'h72' } })
  expect(capture(id, 192)).toMatchObject({ snapshot: { checkpoint: 'd7' } })
  expect(due(200, { includeOverdue: true })).toMatchObject({ due: [] })
})

test('due pagination keeps the original asOf and handles equal deadlines', () => {
  publish()
  publish({ mediaId: 'second', permalink: 'https://instagram.com/p/second/' })
  const filters = { accountId: account.accountId, includeOverdue: true, limit: 1 }
  const first = run('list_due_checkpoints', { ...filters, asOf: at(73) }) as { nextCursor: string; due: { itemId: string }[] }
  const second = run('list_due_checkpoints', { ...filters, cursor: first.nextCursor }) as typeof first
  expect(second).toMatchObject({ asOf: at(73), due: [{ checkpoint: 'h24' }] })
  expect(second.due[0].itemId).not.toBe(first.due[0].itemId)
  expect(run('list_due_checkpoints', { ...filters, cursor: second.nextCursor })).toMatchObject({ due: [{ checkpoint: 'h72' }] })
  expect(run('list_due_checkpoints', { ...filters, asOf: at(73), accountId: 'another' })).toMatchObject({ due: [] })
})

test('account measurements distinguish point and period, compare like sources, and page without mixing accounts', () => {
  const base = { ...account, source: 'manual', capturedAt: at(12) }
  const save = (fields = {}) => run('upsert_account_snapshot', { ...base, ...fields })
  save({ followers: 5, capturedAt: at(-1) })
  save({ followers: 99, capturedAt: at(11), source: 'public' })
  save({ followers: 42, accountId: 'other' })
  save({ followers: 7 })
  const range = { periodStart: '2026-12-27T21:00:00Z', periodEnd: '2026-12-28T21:00:00Z', capturedAt: at(24),
    reach: 30, gainedFollowers: 2, lostFollowers: 0, idempotencyKey: 'report' }
  save({ ...range, periodStart: at(-24), reach: 600, idempotencyKey: 'longer' })
  const result = save(range)
  expect(save(range)).toEqual({ ...result, action: 'unchanged' })
  expect(() => save({ ...range, reach: 0 })).toThrow()
  expect(() => save({ ...range, periodEnd: null })).toThrow()
  expect(() => save({ reach: 1 })).toThrow()
  const filter = { platform: account.platform, accountId: account.accountId, source: 'manual', capturedFrom: at(24), limit: 1 }
  const page = run('list_account_snapshots', filter) as { snapshots: { reach: number }[]; nextCursor: string }
  const next = run('list_account_snapshots', { ...filter, cursor: page.nextCursor }) as typeof page
  expect(next.nextCursor).toBeNull()
  expect([page.snapshots[0].reach, next.snapshots[0].reach].sort((a, b) => a - b)).toEqual([30, 600])
  expect(run('get_analytics_summary', { ...period, source: 'manual' })).toMatchObject({ account: {
    current: { followers: 7 }, previous: { followers: 5 }, followersDelta: 2, period: { reach: 30, lostFollowers: 0 } } })
})

test('automatic account source selection skips intervening measurements from other sources', () => {
  const save = (hours: number, followers: number, source: string) => run('upsert_account_snapshot', {
    ...account, capturedAt: at(hours), followers, source,
  })
  save(1, 21, 'manual')
  save(2, 400, 'public')
  save(3, 20, 'manual')
  expect(run('get_analytics_summary', period)).toMatchObject({ source: 'manual', account: { followersDelta: -1 } })
})

test('corrected publication time does not relabel old measurements or suppress a new due checkpoint', () => {
  const { id } = publish().item
  capture(id, 24)
  publish({ publishedAt: at(1) })
  expect(run('get_analytics_summary', { ...period, checkpoint: 'h24' })).toMatchObject({ sampleSize: 0, missingCount: 1 })
  expect(run('list_due_checkpoints', { asOf: at(25) })).toMatchObject({ due: [{ itemId: id, dueAt: at(25) }] })
  expect(run('list_publication_snapshots', { itemId: id })).toMatchObject({ snapshots: [{ publishedAt: at(0) }] })
})

test('summary selects one source and nearest snapshot per item; no false zeros or cross-age totals', () => {
  const first = publish().item.id
  const second = publish({ mediaId: 'other', permalink: 'https://instagram.com/p/other/' }).item.id
  publish({ mediaId: 'outside', permalink: 'https://instagram.com/p/outside/', publishedAt: '2026-12-28T21:00:00Z' })
  capture(first, 22, { views: 42 })
  capture(first, 24, { saves: 5, qualityNote: 'Поддержка близких' })
  capture(first, 25, { views: 10 })
  capture(first, 24, { views: 900, source: 'public' })
  capture(second, 24, { views: 3 })
  capture(second, 72, { views: 30 })
  const result = run('get_analytics_summary', { ...period, checkpoint: 'h24' }) as {
    warnings: string[]; rows: { item: Card; savesPerView: number | null }[]
  }
  expect(result).toMatchObject({ source: 'manual', sampleSize: 2, missingCount: 0, totals: { views: 3, reach: null, saves: 5 },
    periodStart: '2026-12-27T21:00:00.000Z', periodEnd: '2026-12-28T21:00:00.000Z',
    groups: [{ key: 'carousel', sampleSize: 2, totals: { views: 3 }, knownCounts: { saves: 1 } }] })
  expect(result.warnings.length).toBeGreaterThan(0)
  expect(result.rows.find(row => row.item.id === first)?.savesPerView).toBeNull()
  expect(run('get_analytics_summary', { ...period, source: 'public', checkpoint: 'h24' }))
    .toMatchObject({ sampleSize: 1, missingCount: 1, totals: { views: 900 } })
  expect(run('get_analytics_summary', period)).toMatchObject({ totals: { views: null } })
  expect(run('get_analytics_summary', { ...period, checkpoint: 'd7' }))
    .toMatchObject({ sampleSize: 0, missingCount: 2, totals: { views: null } })
})
