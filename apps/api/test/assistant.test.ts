import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AssistantEvent, AssistantPage } from '@blog/shared'
import { initAnalytics } from '../src/analytics'
import { markEvents } from '../src/assistant'
import { migrate, migrateV2 } from '../src/migration'
import { execute, initialize } from '../src/registry'
import { openStore, type Store } from '../src/store'

let store: Store
beforeEach(() => { store = openStore(':memory:'); initialize(store) })
afterEach(() => store.close())
const base = { category: 'sync', title: 'Проверка', body: 'Ёжик', operationId: 'sync:mock', occurredAt: '2025-01-01T22:00:00Z' }
function add(key: string, extra = {}, actor: 'producer' | 'owner' = 'producer') {
  return execute(store, 'create_assistant_event', { ...base, idempotencyKey: key, ...extra }, actor) as {
    event: AssistantEvent; action: string; pushQueuedCount: number
  }
}
function list(input = {}) { return execute(store, 'list_assistant_events', input, 'producer') as AssistantPage }

test('producer writes a single verified summary, event and deliveries are atomic, replay returns current read-state', () => {
  const { db } = store
  const item = store.insert({ title: 'Пост', channel: 'instagram', date: '2025-01-01', status: 'published', publishedAt: '2025-01-01T00:00:00Z' }, 'producer')
  for (let i = 0; i < 10; i++) execute(store, 'upsert_publication_snapshot', {
    itemId: item.id, source: 'manual', views: i, capturedAt: `2025-01-01T0${i}:00:00Z`,
  }, 'producer')
  expect(list().events).toEqual([])
  db.run(`INSERT INTO push_subscriptions(id,endpoint,p256dh,auth,label,createdAt,lastCheckedAt,active,sinceSeq)
    VALUES('mock','mock','mock','mock','mock','mock','mock',1,0)`)
  const input = { status: 'completed', summary: { snapshotsCreated: 10, warningsCount: 0 }, related: [{ kind: 'item', id: item.id }] }
  db.run("CREATE TRIGGER reject_job BEFORE INSERT ON push_outbox BEGIN SELECT RAISE(ABORT,'rollback'); END")
  expect(() => add('done', input)).toThrow()
  expect(list().events).toHaveLength(0)
  db.run('DROP TRIGGER reject_job')
  const result = add('done', input)
  expect(result).toMatchObject({ action: 'created', pushQueuedCount: 1, event: { actorKind: 'producer', ...input } })
  markEvents(db, {}, { kind: 'event', id: result.event.id, read: true })
  expect(add('done', input)).toMatchObject({ action: 'unchanged', pushQueuedCount: 0, event: { id: result.event.id, readAt: expect.any(String) } })
  expect(() => add('done')).toThrow(expect.objectContaining({ code: 'CONFLICT' }))
  expect(list().events).toHaveLength(1)
  expect(add('done', { pushPolicy: 'silent' }, 'owner').event.actorKind).toBe('owner')
  expect(db.query('SELECT id FROM push_outbox').all()).toHaveLength(1)
})

test('tied instants use insertion order, filters include local date, mark-all stops at the original cutoff', () => {
  const first = add('1', { status: 'started' })
  for (const status of ['partial', 'failed', 'completed']) add(status, { status })
  const query = { category: 'sync', search: 'ёЖ', operationId: 'sync:mock', dateFrom: '2025-01-02', dateTo: '2025-01-02', limit: 2 }
  const page = list(query)
  expect(page.events.map(e => e.status)).toEqual(['completed', 'failed'])
  expect(list({ ...query, cursor: page.nextCursor }).events.map(e => e.status)).toEqual(['partial', 'started'])
  expect(() => list({ ...query, cursor: page.nextCursor, unread: true })).toThrow()
  expect(list({ status: 'started', dateTo: '2025-01-01' }).events).toEqual([])
  const newEvent = add('later', { occurredAt: '2024-12-30T00:00:00Z' }).event
  expect(markEvents(store.db, { cutoff: page.cutoff }, { kind: 'read-all' }).unreadCount).toBe(1)
  expect(list({ unread: true }).events).toEqual([newEvent])
  markEvents(store.db, {}, { kind: 'event', id: first.event.id, read: false })
  expect(list({ unread: false }).events).toHaveLength(3)
  expect(list().unreadCount).toBe(2)
})

test('strict inputs, internal links, rate limits and data-only history after linked item deletion', () => {
  for (const extra of [{ actorKind: 'owner' }, { readAt: null }, { title: ' ' }, { body: 'x'.repeat(10001) }, { idempotencyKey: '' },
    { pushPolicy: 'force' }, { summary: { raw: 'private' } }, { summary: { creditsUsed: -1 } }, { occurredAt: '2099-01-01T00:00:00Z' },
    { related: [{ kind: 'section', section: 'https://example.test' }] }, { related: [{ kind: 'analytics', url: '/' }] },
    { related: [{ kind: 'item', id: crypto.randomUUID() }] }, { related: [{ kind: 'artifact', id: crypto.randomUUID() }] }]) {
    expect(() => add('bad', extra)).toThrow()
  }
  const item = store.insert({ title: 'Тема', channel: 'blog' }, 'producer')
  const data = { occurredAt: null, related: [{ kind: 'item', id: item.id }] }
  const { event } = add('linked', data)
  expect(event.occurredAt).toBe(event.createdAt)
  expect(store.remove(item.id)).toBe(true)
  expect(execute(store, 'get_assistant_event', { id: event.id }, 'producer')).toMatchObject({ event })
  for (let n = 1; n < 60; n++) add(String(n))
  expect(() => add('over')).toThrow(expect.objectContaining({ code: 'UNAVAILABLE' }))
  expect(add('linked', data).action).toBe('unchanged')
})

test('V2 WAL fixture with 7 ideas, 7 posts and 17 measurements survives migration, repeat and restore', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pero-v3-'))
  const path = join(dir, 'fixture.sqlite')
  const db = new Database(path, { create: true, strict: true })
  try {
    db.run('PRAGMA journal_mode=WAL')
    migrateV2(db)
    initAnalytics(db)
    const at = '2025-01-01T00:00:00.000Z'
    const ids = Array.from({ length: 14 }, () => crypto.randomUUID())
    ids.forEach((id, i) => db.query(`INSERT INTO items(id,title,notes,channel,date,status,createdAt,updatedAt,script,publishedAt)
      VALUES(?,?,?,'blog',?,?,?,?,?,?)`).run(id, 'Тема', 'Заметки', i < 7 ? null : '2025-01-01', i < 7 ? 'draft' : 'published', at, at, 'Сценарий', i < 7 ? null : at))
    for (let i = 0; i < 17; i++) db.query(`INSERT INTO publication_metric_snapshots(id,capturedAt,ingestedAt,source,itemId,publishedAt,ageMinutes,checkpoint,views)
      VALUES(?,?,?,'manual',?,?,?,'custom',?)`).run(crypto.randomUUID(), new Date(Date.parse(at) + i * 60000).toISOString(), at, ids[7 + i % 7], at, i, i)
    const rows = (connection: Database) => ['items', 'publication_metric_snapshots'].map(table => connection.query(`SELECT * FROM ${table} ORDER BY id`).all())
    const original = rows(db)
    migrate(db, path)
    migrate(db, path)
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 4 })
    expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
    expect(rows(db)).toEqual(original)
    const copies = readdirSync(dir).filter(name => name.includes('.pre-v3-') && name.endsWith('.sqlite'))
    expect(copies).toHaveLength(1)
    const restored = new Database(join(dir, copies[0]), { readonly: true })
    try {
      expect(restored.query('PRAGMA user_version').get()).toEqual({ user_version: 2 })
      expect(rows(restored)).toEqual(original)
    } finally { restored.close() }
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }) }
})
