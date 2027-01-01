import { afterEach, beforeEach, expect, test } from 'bun:test'
import { createApp } from '../src/app'
import { openStore, type Store } from '../src/store'
import { analytics, initAnalytics } from '../src/analytics'
import { experiments, experimentLinksForItem, initExperiments } from '../src/experiments'

let store: Store
beforeEach(() => {
  store = openStore(':memory:')
  createApp(store, 'test-secret')
  initAnalytics(store.db)
  initExperiments(store.db)
})
afterEach(() => store.close())

const plan = {
  title: 'Игры', hypothesis: 'Личная позиция привлекает больше читателей',
  targetCheckpoint: 'h72', targetMetric: 'savesPerView',
  comparisonRule: 'По три ролика на вариант', successCondition: 'Рост на 10%',
} as const
const publishedAt = '2026-12-01T10:00:00.000Z'
const create = (fields: object = {}) => (experiments.create_experiment.run(store, { ...plan, ...fields }, 'owner') as {
  experiment: { id: string; revision: number }
}).experiment
const get = (id: string) => experiments.get_experiment.run(store, { id }, 'owner') as {
  experiment: { revision: number }; links: { itemId: string }[]
  summary: { observations: { itemId: string; source: string; value: number | null }[]; groups: object[]; warnings: string[]; history: object[] }
}
const link = (experimentId: string, itemId: string, fields: object = {}) =>
  experiments.link_experiment_item.run(store, { experimentId, itemId, ...fields }, 'owner')
const published = (accountId = 'blog') => store.insert({
  title: 'Ролик', channel: 'instagram', date: '2026-12-01', status: 'published', publishedAt, externalAccountId: accountId,
}, 'owner').id
function snapshot(itemId: string, hours: number, fields: object) {
  const capturedAt = new Date(Date.parse(publishedAt) + hours * 3600000).toISOString()
  analytics.upsert_publication_snapshot.run(store, { itemId, capturedAt, source: 'manual', ...fields }, 'owner')
}

test('checkpoint selection uses exact timestamps rather than truncated minutes', () => {
  const itemId = published()
  const { id } = create({ targetMetric: 'views', targetCheckpoint: 'h24' })
  link(id, itemId)
  snapshot(itemId, 24 - 1 / 3600, { views: 1 })
  snapshot(itemId, 24 + 59 / 3600, { views: 59 })
  expect(get(id).summary.observations[0].value).toBe(1)
})

test('strict inputs, no client IDs, valid checkpoints and chronological UTC dates', () => {
  for (const fields of [{ id: crypto.randomUUID() }, { hypothesis: ' ' }, { title: '' }, { targetCheckpoint: 'custom' },
    { startedAt: '2027-01-01' }, { startedAt: publishedAt, endedAt: '2026-12-01T09:00:00Z' }, { status: 'concluded' }]) {
    expect(() => create(fields)).toThrow()
  }
  const { id } = create()
  for (const changes of [{}, { revision: 50 }, { hypothesis: null }]) {
    expect(() => experiments.update_experiment.run(store, { id, expectedRevision: 1, changes }, 'owner')).toThrow()
  }
  expect(() => link(id, crypto.randomUUID())).toThrow()
  expect(() => get(crypto.randomUUID())).toThrow()
  expect(get(id)).toMatchObject({ experiment: { ...plan, revision: 1, status: 'draft', result: null }, links: [] })
})

test('create retries return the current experiment; stale writes and conflicting keys never overwrite it', () => {
  const retry = { idempotencyKey: 'experiment-1' }
  const { id } = create(retry)
  expect(create(retry).id).toBe(id)
  expect(() => create({ ...retry, targetMetric: 'views' })).toThrow()
  const changes = { status: 'active', startedAt: publishedAt, nextAction: '  ' } as const
  expect(experiments.update_experiment.run(store, { id, expectedRevision: 1, changes }, 'owner')).toMatchObject({
    experiment: { ...plan, status: 'active', startedAt: publishedAt, nextAction: null, revision: 2 },
  })
  expect(() => experiments.update_experiment.run(store, { id, expectedRevision: 1, changes: { title: 'Старая версия' } }, 'producer'))
    .toThrow(expect.objectContaining({ code: 'CONFLICT', currentRevision: 2 }))
  expect(create(retry)).toMatchObject({ id, title: plan.title, revision: 2 })
  expect(experiments.list_experiments.run(store, {}, 'owner')).toMatchObject({ experiments: [{ id }], nextCursor: null })
})

test('many-to-many links survive initialization and both V1 moves; unlink leaves card and other experiment intact', () => {
  const itemId = store.insert({ title: 'Идея', channel: 'blog', script: 'Сценарий' }, 'owner').id
  const first = create().id
  const second = create().id
  link(first, itemId, { variant: 'test', note: 'Личное' })
  expect(link(first, itemId)).toMatchObject({ action: 'unchanged', link: { variant: 'test', note: 'Личное' } })
  expect(link(first, itemId, { note: '  ' })).toMatchObject({ action: 'updated', link: { variant: 'test', note: null } })
  expect(link(second, itemId)).toMatchObject({ link: { variant: 'unspecified' } })
  initExperiments(store.db)
  expect(store.db.query<{ name: string }, []>('PRAGMA table_info(experiment_items)').all().map(row => row.name))
    .toEqual(['experimentId', 'itemId', 'variant', 'note'])
  expect(experimentLinksForItem(store.db, itemId)).toHaveLength(2)
  store.update(itemId, { date: '2027-02-01', status: 'planned' })
  expect(get(first).links).toMatchObject([{ itemId, date: '2027-02-01', variant: 'test' }])
  store.update(itemId, { date: null, status: 'draft' })
  expect(get(first).links).toMatchObject([{ itemId, date: null }])
  const remove = () => experiments.unlink_experiment_item.run(store, { experimentId: first, itemId }, 'owner')
  expect(remove()).toEqual({ removed: true })
  expect(remove()).toEqual({ removed: false })
  expect(store.read(itemId).script).toBe('Сценарий')
  expect(experimentLinksForItem(store.db, itemId)).toMatchObject([{ experimentId: second, hypothesis: plan.hypothesis }])
})

test('topic and status filters compose; repeated topics and tied timestamps do not duplicate or skip rows', () => {
  const topicId = store.db.query<{ id: string }, []>('SELECT id FROM topics LIMIT 1').get()!.id
  const items = ['А', 'Б'].map(title => store.insert({ title, channel: 'blog', topicId }, 'owner'))
  const ids = [create().id, create().id]
  for (const id of [...ids, create({ status: 'active' }).id]) for (const item of items) link(id, item.id)
  create()
  store.db.query('UPDATE experiments SET createdAt=?').run(publishedAt)
  const list = (cursor?: string, status: 'draft' | 'active' = 'draft') => experiments.list_experiments.run(store,
    { limit: 1, topicId, status, cursor }, 'owner') as { experiments: { id: string }[]; nextCursor: string | null }
  const first = list()
  expect(first.nextCursor).toBeTruthy()
  const next = list(first.nextCursor!)
  expect(next.nextCursor).toBeNull()
  expect([...first.experiments, ...next.experiments].map(e => e.id).sort()).toEqual(ids.sort())
  expect(() => list(first.nextCursor!, 'active')).toThrow()
  expect(() => list('broken')).toThrow()
})

test('nearest eligible observation per item and source; no pooling accounts, ages, absent values or zero denominators', () => {
  const id = create({ status: 'active' }).id
  const a = published(), b = published(), c = published('other'), d = published()
  for (const itemId of [a, b, c, d]) link(id, itemId, { variant: 'test' })
  snapshot(a, 24, { views: 10, saves: 10 })
  snapshot(a, 70, { views: 10, saves: 9 })
  snapshot(a, 72, { views: 10, saves: 0, qualityNote: 'Неполные данные' })
  snapshot(a, 73, { views: 20, saves: 5, source: 'public' })
  snapshot(b, 72, { views: 0, saves: 1 })
  snapshot(c, 71, { views: 100, saves: 8 })
  snapshot(d, 90, { views: 4, saves: 2 })
  snapshot(d, 72, { views: 4 })
  const { summary, experiment } = get(id)
  expect(experiment).toMatchObject({ status: 'active', conclusion: null })
  expect(summary).toMatchObject({ sampleSize: 2, missingCount: 2 })
  expect(summary.observations).toHaveLength(5)
  expect(summary.observations).toContainEqual(expect.objectContaining({ itemId: a, ageMinutes: 4320, value: 0 }))
  for (const itemId of [b, d]) expect(summary.observations.find(row => row.itemId === itemId)?.value).toBeNull()
  for (const group of [{ source: 'manual', accountId: 'blog', mean: 0 }, { source: 'public', mean: 0.25 },
    { source: 'manual', accountId: 'other', mean: 0.08 }]) {
    expect(summary.groups).toContainEqual(expect.objectContaining({ ...group, variant: 'test', sampleSize: 1 }))
  }
  expect(summary.groups).toContainEqual(expect.objectContaining({ variant: 'control', sampleSize: 0, mean: null }))
  expect(summary.warnings.join(' ')).toContain('Мало наблюдений')
})

test('manual conclusions preserve actor, limitations and the evidence at each revision', () => {
  const id = create({ targetMetric: 'avgWatchedPct' }).id
  const itemId = published()
  link(id, itemId, { variant: 'control' })
  snapshot(itemId, 72, { avgWatchedPct: 123 })
  const input = { id, expectedRevision: 1, result: 'Один замер', conclusion: 'Данных мало', nextAction: 'Повторить' }
  expect(experiments.conclude_experiment.run(store, input, 'owner')).toMatchObject({
    experiment: { revision: 2, status: 'concluded', endedAt: expect.any(String), result: input.result },
  })
  expect(() => experiments.conclude_experiment.run(store, input, 'producer')).toThrow()
  experiments.unlink_experiment_item.run(store, { experimentId: id, itemId }, 'owner')
  experiments.update_experiment.run(store, { id, expectedRevision: 2, changes: { title: 'Новое название' } }, 'owner')
  expect(get(id).summary.history).toHaveLength(1)
  experiments.conclude_experiment.run(store, { ...input, expectedRevision: 3, conclusion: 'Пересмотрено', nextAction: null }, 'producer')
  const history = get(id).summary.history
  expect(history).toHaveLength(2)
  expect(history[0]).toMatchObject({ actor: 'producer', experiment: { revision: 4, nextAction: null }, evidence: { summary: { sampleSize: 0 } } })
  expect(history[1]).toMatchObject({ actor: 'owner', experiment: { conclusion: input.conclusion, nextAction: input.nextAction },
    evidence: { links: [{ itemId }], summary: { sampleSize: 1, warnings: expect.any(Array), observations: [{ value: 123 }] } } })
})
