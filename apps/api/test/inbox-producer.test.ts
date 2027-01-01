import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { AssistantEvent, InboxRequest } from '@blog/shared'
import { markEvents } from '../src/assistant'
import { readRequest, transition } from '../src/inbox-common'
import { inboxProducer } from '../src/inbox-producer'
import { execute, executeProducer, initialize } from '../src/registry'
import { openStore, type Store } from '../src/store'

let store: Store
beforeEach(() => { store = openStore(':memory:'); initialize(store) })
afterEach(() => store.close())
const error = (code: string) => expect.objectContaining({ code })
const thread = crypto.randomUUID()

function queue(threadId: string = thread) {
  const id = crypto.randomUUID()
  const now = new Date().toISOString()
  store.db.query(`INSERT INTO assistant_requests
    (id,clientRequestId,body,actorKind,threadId,related,status,createdAt,updatedAt,sequence,revision,attempts)
    SELECT ?,?,?,'owner',?,'[]','queued',?,?,coalesce(max(sequence),0)+1,1,0 FROM assistant_requests`)
    .run(id, crypto.randomUUID(), `Задание ${id}`, threadId, now, now)
  return id
}
function list(input = {}) {
  return executeProducer(store, 'list_assistant_requests', input, 'producer') as { requests: { id: string }[]; nextCursor: string | null }
}
function get(id: string) {
  return executeProducer(store, 'get_assistant_request', { id }, 'producer') as { request: InboxRequest; history: unknown[] }
}
function claim(claimKey: string, requestId?: string) {
  return executeProducer(store, 'claim_assistant_request', { claimKey, requestId }, 'producer')
}
function start(id: string, key = 'run:1') {
  const result = claim(key, id) as { request: InboxRequest; leaseId: string; leaseExpiresAt: string }
  expect(result).toMatchObject({ action: 'claimed', request: { id, status: 'in_progress', attempts: 1, revision: 2 } })
  return { id, leaseId: result.leaseId, expectedRevision: result.request.revision }
}

test('queued summaries are FIFO and private; only the original claim returns a live lease', () => {
  const first = queue(), second = queue()
  const filters = { status: 'queued', limit: 1 }
  const page = list(filters)
  expect(page.requests.map(row => row.id)).toEqual([first])
  expect(page.nextCursor).toBeString()
  expect(list({ ...filters, cursor: page.nextCursor }).requests.map(row => row.id)).toEqual([second])
  expect(JSON.stringify(page)).not.toMatch(/body|related|Задание|claimKey|leaseId/)
  expect(() => get(first)).toThrow(error('CONFLICT'))
  expect(() => claim('skip', second)).toThrow(error('CONFLICT'))
  const { leaseId } = start(first)
  const replay = claim('run:1', first) as { request: InboxRequest; leaseExpiresAt: string }
  expect(replay).toMatchObject({ action: 'unchanged', leaseId, request: { body: `Задание ${first}`, revision: 2, attempts: 1 } })
  expect(Date.parse(replay.leaseExpiresAt) - Date.parse(replay.request.claimedAt!)).toBe(900_000)
  expect(() => claim('run:1')).toThrow(error('CONFLICT'))
  const detail = get(first)
  expect(detail.request).toEqual(replay.request)
  expect(detail.history).toBeArray()
  const publicData = JSON.stringify([list(), detail, store.db.query('SELECT * FROM request_keys').all(),
    store.db.query('SELECT * FROM assistant_request_transitions').all()])
  expect(publicData).not.toContain(leaseId)
  expect(JSON.stringify([list(), detail])).not.toMatch(/leaseId|leaseExpiresAt|claimKey|run:1/)
  expect(JSON.stringify(detail)).not.toContain(`Задание ${second}`)
})

test('competing claims cannot share a thread or consume work on an empty/busy retry', () => {
  expect(claim('empty')).toEqual({ action: 'empty' })
  const first = queue(), waiting = queue()
  expect(claim('empty')).toEqual({ action: 'empty' })
  expect(claim('winner')).toMatchObject({ action: 'claimed', request: { id: first } })
  expect(claim('loser')).toEqual({ action: 'busy' })
  expect(claim('waiting', waiting)).toEqual({ action: 'busy' })
  const other = queue(crypto.randomUUID())
  expect(claim('loser')).toEqual({ action: 'busy' })
  expect(() => claim('loser', other)).toThrow(error('CONFLICT'))
  expect(claim('independent')).toMatchObject({ action: 'claimed', request: { id: other } })
  expect(list({ status: 'queued' }).requests.map(row => row.id)).toEqual([waiting])
  const recovered = claim('winner') as { leaseId: string; request: InboxRequest }
  resolve({ id: first, leaseId: recovered.leaseId, expectedRevision: recovered.request.revision })
  expect(claim('winner')).toEqual({ action: 'unchanged', request: get(first).request })
  expect(claim('waiting', waiting)).toEqual({ action: 'busy' })
  expect(() => claim('retry-finished', first)).toThrow(error('CONFLICT'))
  expect(claim('fresh')).toMatchObject({ action: 'claimed', request: { id: waiting } })
})

const answer = { idempotencyKey: 'answer', status: 'completed', title: 'Готово', body: 'Проверил публикации.' }
function progress(input: object) {
  return executeProducer(store, 'update_assistant_request_progress', input, 'producer') as {
    request: InboxRequest; leaseExpiresAt: string | null; action: string
  }
}
function resolve(input: object) {
  return executeProducer(store, 'resolve_assistant_request', { ...answer, ...input }, 'producer') as {
    request: InboxRequest; event: AssistantEvent; action: string; pushQueuedCount: number
  }
}
function subscribe() {
  store.db.run(`INSERT INTO push_subscriptions(id,endpoint,p256dh,auth,label,createdAt,lastCheckedAt,active,sinceSeq)
    VALUES('mock','mock','mock','mock','mock','mock','mock',1,0)`)
}

test('producer-only strict schemas reject forged identities, links, event fields and invalid limits', () => {
  const lease = start(queue())
  const beat = { ...lease, idempotencyKey: 'beat' }
  const samples = {
    list_assistant_requests: {}, get_assistant_request: { id: lease.id }, claim_assistant_request: { claimKey: 'other' },
    update_assistant_request_progress: beat, resolve_assistant_request: { ...lease, ...answer },
  }
  for (const name of Object.keys(samples) as (keyof typeof samples)[]) {
    for (const actor of ['owner', 'system'] as const) {
      expect(() => inboxProducer[name].run(store, samples[name], actor)).toThrow(error('FORBIDDEN'))
    }
    expect(() => executeProducer(store, name, { ...samples[name], actorKind: 'producer' }, 'producer')).toThrow(error('INVALID_ARGUMENT'))
  }
  for (const key of ['', ' ', 'x'.repeat(256), 'key\n', 'x\x00y', '\x7f', 'x\x85']) {
    expect(() => claim(key)).toThrow(error('INVALID_ARGUMENT'))
    expect(() => progress({ ...beat, idempotencyKey: key })).toThrow(error('INVALID_ARGUMENT'))
  }
  for (const extra of [{ leaseId: 'bad' }, { expectedRevision: 0 }, { progressText: 'x'.repeat(1001) }, { progressText: 'a\0b' }, { progressText: 'a\x1bb' },
    { extendLeaseSeconds: 0 }, { extendLeaseSeconds: 1.1 }, { extendLeaseSeconds: 1801 }]) {
    expect(() => progress({ ...beat, ...extra })).toThrow(error('INVALID_ARGUMENT'))
  }
  for (const extra of [{ requestId: lease.id }, { operationId: 'forged' }, { pushPolicy: 'silent' }, { status: 'needs_action' },
    { title: 'x'.repeat(141) }, { title: 'x\ny' }, { body: ' ' }, { body: 'a\x1bb' }, { body: 'x'.repeat(10001) }, { summary: { creditsUsed: -1 } },
    { related: [{ kind: 'analytics', url: '/' }] }, { related: [{ kind: 'assistant_request', id: lease.id }] }]) {
    expect(() => resolve({ ...lease, ...extra })).toThrow(error('INVALID_ARGUMENT'))
  }
  expect(get(lease.id).request.revision).toBe(2)
})

test('lease and revision guard writes; identical heartbeats replay the latest milestone without rolling back or extending', () => {
  const lease = start(queue())
  const first = { ...lease, idempotencyKey: 'beat', progressText: 'Проверяю', extendLeaseSeconds: 1800 }
  for (const invalid of [{ leaseId: crypto.randomUUID() }, { expectedRevision: 1 }]) {
    expect(() => progress({ ...first, ...invalid })).toThrow(error('CONFLICT'))
    expect(() => resolve({ ...lease, ...invalid })).toThrow(error('CONFLICT'))
  }
  expect(() => progress({ ...first, idempotencyKey: 'run:1' })).toThrow(error('CONFLICT'))
  const before = Date.now()
  const result = progress(first)
  expect(result).toMatchObject({ action: 'updated', request: { revision: 3, progressText: first.progressText } })
  expect(Date.parse(result.leaseExpiresAt!)).toBeWithin(before + 1_800_000, Date.now() + 1_800_001)
  const second = progress({ ...lease, expectedRevision: 3, idempotencyKey: 'next', extendLeaseSeconds: 1 })
  expect(second).toMatchObject({ request: { revision: 4, progressText: first.progressText }, leaseExpiresAt: result.leaseExpiresAt })
  expect(progress(first)).toEqual({ ...second, action: 'unchanged' })
  expect(claim('run:1', lease.id)).toMatchObject({ action: 'unchanged', leaseId: lease.leaseId, leaseExpiresAt: second.leaseExpiresAt })
  expect(() => progress({ ...first, progressText: 'Другое' })).toThrow(error('CONFLICT'))
  expect(() => progress({ ...first, id: crypto.randomUUID() })).toThrow(error('CONFLICT'))
  expect(() => resolve({ ...lease, expectedRevision: 4, idempotencyKey: 'beat' })).toThrow(error('CONFLICT'))
  expect(JSON.stringify([second, store.db.query('SELECT * FROM request_keys').all()])).not.toContain(lease.leaseId)
})

test('expiry survives a rejected write, cannot be renewed or replayed and never requeues unknown work', () => {
  const lease = start(queue())
  const beat = { ...lease, idempotencyKey: 'beat' }
  progress(beat)
  const current = { ...lease, expectedRevision: 3 }
  store.db.query('UPDATE assistant_requests SET leaseExpiresAt=? WHERE id=?').run(new Date().toISOString(), lease.id)
  expect(() => resolve(current)).toThrow(error('CONFLICT'))
  expect(readRequest(store.db, lease.id)).toMatchObject({ status: 'needs_review', leaseId: null, leaseExpiresAt: null, attempts: 1 })
  expect(() => progress({ ...current, idempotencyKey: 'late' })).toThrow(error('CONFLICT'))
  expect(progress(beat)).toMatchObject({ action: 'unchanged', request: { status: 'needs_review' }, leaseExpiresAt: null })
  const next = queue()
  expect(claim('run:1', lease.id)).toEqual({ action: 'unchanged', request: get(lease.id).request })
  expect(claim('new')).toMatchObject({ action: 'claimed', request: { id: next } })
  expect(store.db.query('SELECT id FROM assistant_events').all()).toEqual([])
})

for (const status of ['cancelled', 'partial', 'completed']) {
  test(`cancellation requires a fresh revision and allows an honest ${status} result`, () => {
    const lease = start(queue())
    expect(() => resolve({ ...lease, status: 'cancelled' })).toThrow(error('CONFLICT'))
    const { db } = store
    const cancellationRequestedAt = new Date().toISOString()
    const row = db.transaction(() => transition(db, readRequest(db, lease.id), 'in_progress', 'owner', 'cancel_requested',
      { cancellationRequestedAt })).immediate()
    expect(() => resolve({ ...lease, status })).toThrow(error('CONFLICT'))
    const current = { ...lease, expectedRevision: row.revision }
    expect(progress({ ...current, idempotencyKey: 'stop', extendLeaseSeconds: 1800 })).toMatchObject({
      action: 'unchanged', leaseExpiresAt: row.leaseExpiresAt, request: { cancellationRequestedAt, revision: row.revision },
    })
    for (const invalid of ['failed', 'awaiting_input']) expect(() => resolve({ ...current, status: invalid })).toThrow(error('CONFLICT'))
    expect(resolve({ ...current, status })).toMatchObject({ request: { status }, event: { status } })
    expect(() => resolve({ ...current, idempotencyKey: 'late' })).toThrow(error('CONFLICT'))
  })
}

for (const status of ['completed', 'awaiting_input', 'failed'] as const) {
  test(`${status} commits one linked unread reply and push; retries return the same event with current read state`, () => {
    subscribe()
    const lease = start(queue())
    const input = { ...lease, status, summary: { snapshotsCreated: 2 } }
    const result = resolve(input)
    const question = status === 'awaiting_input'
    expect(result).toMatchObject({ action: 'created', pushQueuedCount: 1,
      request: { status, revision: 3, finishedAt: expect.any(String), response: result.event, responseEventId: result.event.id },
      event: { status: question ? 'needs_action' : status, category: question ? 'question' : 'task', summary: input.summary,
        operationId: `request:${lease.id}`, actorKind: 'producer', readAt: null, pushPolicy: 'default' },
    })
    expect(result.event.related).toContainEqual(expect.objectContaining({ kind: 'assistant_request', id: lease.id }))
    expect(readRequest(store.db, lease.id)).toMatchObject({ leaseId: null, leaseExpiresAt: null })
    markEvents(store.db, {}, { kind: 'event', id: result.event.id, read: true })
    expect(resolve(input)).toMatchObject({ action: 'unchanged', pushQueuedCount: 0, event: { id: result.event.id, readAt: expect.any(String) } })
    for (const change of [{ body: 'Другой ответ' }, { leaseId: crypto.randomUUID() }, { expectedRevision: 3 }, { idempotencyKey: 'again' }]) {
      expect(() => resolve({ ...input, ...change })).toThrow(error('CONFLICT'))
    }
    expect(claim('run:1', lease.id)).not.toHaveProperty('leaseId')
    expect(store.db.query('SELECT id FROM assistant_events').all()).toEqual([{ id: result.event.id }])
    expect(store.db.query('SELECT eventId FROM push_outbox').all()).toEqual([{ eventId: result.event.id }])
    expect(JSON.stringify(store.db.query('SELECT * FROM request_keys').all())).not.toContain(lease.leaseId)
    const next = queue()
    start(next, 'follow-up')
    expect(get(lease.id).request.status).toBe(status)
  })
}

test('failure after creating the response rolls back the event, push and keys; the same resolve can succeed', () => {
  subscribe()
  const lease = start(queue())
  const { db } = store
  db.run(`CREATE TRIGGER reject_finish BEFORE UPDATE ON assistant_requests WHEN NEW.responseEventId IS NOT NULL
    BEGIN SELECT RAISE(ABORT,'rollback'); END`)
  expect(() => resolve(lease)).toThrow()
  expect(get(lease.id).request).toMatchObject({ status: 'in_progress', revision: 2, response: null })
  expect(db.query('SELECT id FROM assistant_events').all()).toEqual([])
  expect(db.query('SELECT id FROM push_outbox').all()).toEqual([])
  db.run('DROP TRIGGER reject_finish')
  expect(resolve(lease)).toMatchObject({ action: 'created', pushQueuedCount: 1 })
})

test('only ready PDF references can be attached, and the feed works without subscriptions', () => {
  const lease = start(queue())
  const pdf = Buffer.from('%PDF-1.7\n%%EOF\n')
  const sha256 = Bun.CryptoHasher.hash('sha256', pdf, 'hex')
  const { artifactId, uploadId } = execute(store, 'begin_assistant_artifact', {
    fileName: 'report.pdf', mimeType: 'application/pdf', sizeBytes: pdf.length, sha256, idempotencyKey: 'pdf',
  }, 'producer') as { artifactId: string; uploadId: string }
  const input = { ...lease, related: [{ kind: 'artifact' as const, id: artifactId }] }
  expect(() => resolve(input)).toThrow(error('NOT_FOUND'))
  execute(store, 'upload_assistant_artifact_chunk', { uploadId, index: 0, base64: pdf.toString('base64'), chunkSha256: sha256 }, 'producer')
  execute(store, 'complete_assistant_artifact', { uploadId }, 'producer')
  const result = resolve(input)
  expect(result.pushQueuedCount).toBe(0)
  expect(result.event.related).toContainEqual(input.related[0])
  expect(get(lease.id).request.artifacts).toContainEqual(expect.objectContaining({ artifactId }))
})
