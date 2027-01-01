import { afterEach, beforeEach, expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { inboxRoutes, inboxScopes, type InboxOperation, type InboxPage, type InboxRequest } from '@blog/shared'
import { createBff } from '../../web/server/bff'
import { createApp } from '../src/app'
import { openStore, type Store } from '../src/store'

const base = '/api/v2/assistant/requests'
const events = '/api/v2/assistant/events'
const health = `${base}/integration/status`
const secret = crypto.randomUUID()
const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
const env = { ASSISTANT_SIGNAL_ENABLED: 'false', ASSISTANT_REQUESTS_PER_MINUTE: '20', ASSISTANT_REQUESTS_MAX_ACTIVE: '100' }
let previous: Map<string, string | undefined>
let store: Store
let app: ReturnType<typeof createApp>
let dir: string | undefined

function open(path: string) {
  store = openStore(path)
  // Use handle, not listen: no push, signal or expiry worker runs during these tests.
  app = createApp(store, secret)
}
beforeEach(() => {
  previous = new Map(Object.keys(env).map(key => [key, process.env[key]]))
  Object.assign(process.env, env)
  open(':memory:')
})
afterEach(() => {
  for (const [key, value] of previous) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  store.close()
  if (dir) rmSync(dir, { recursive: true, force: true })
  dir = undefined
})

function api(path: string, data?: object, actor: string | null = 'owner', authenticated = true) {
  return app.handle(new Request('http://localhost' + path, { method: data ? 'POST' : 'GET', body: JSON.stringify(data),
    headers: { ...headers, ...(actor && { 'x-pero-actor': actor }), ...(authenticated && { authorization: `Bearer ${secret}` }) },
  }))
}
async function rest(path: string, data?: object, status = 200) {
  const res = await api(path, data)
  expect(res.status).toBe(status)
  expect(res.headers.get('cache-control')).toBe('no-store')
  if (status === 429) expect(res.headers.get('retry-after')).toBe('60')
  const result = await res.json()
  if (status >= 400) expect(result.code).toBe(({ 400: 'INVALID_ARGUMENT', 404: 'NOT_FOUND', 409: 'CONFLICT',
    429: 'RATE_LIMITED', 503: 'UNAVAILABLE' } as Record<number, string>)[status])
  return result
}
const message = (extra = {}) => ({ clientRequestId: crypto.randomUUID(), body: 'Проверить публикации', ...extra })
async function send(input = message()): Promise<InboxRequest> {
  const saved = await rest(base, input, 201)
  expect(saved).toMatchObject({ action: 'created', signalState: 'disabled', request: {
    ...input, actorKind: 'owner', revision: 1, status: 'queued', attempts: 0, response: null,
  } })
  return saved.request
}
const detail = async (id: string): Promise<InboxRequest> => (await rest(`${base}/${id}`)).request
const cancel = (id: string, expectedRevision: number, status = 200) => rest(`${base}/${id}/cancel`, { expectedRevision }, status)
const rpc = (name: InboxOperation, args: object) => ({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
async function producer(name: InboxOperation, args: object, conflict = false) {
  const res = await api('/mcp', rpc(name, args), 'producer')
  expect(res.status).toBe(200)
  const { result } = await res.json()
  if (conflict) expect(result).toMatchObject({ isError: true, structuredContent: { code: 'CONFLICT' } })
  else if (result.isError) throw new Error(`${name}: ${result.structuredContent.code}: ${result.structuredContent.message}`)
  return result.structuredContent
}
async function claim(id: string) {
  const result = await producer('claim_assistant_request', { requestId: id, claimKey: `claim:${id}` })
  expect(result).toMatchObject({ action: 'claimed', leaseId: expect.any(String), request: { id, revision: 2 } })
  return { id, leaseId: result.leaseId, expectedRevision: result.request.revision }
}
const answer = (lease: object, status = 'completed') => ({ ...lease, status, title: 'Ответ', body: 'Приватный результат', idempotencyKey: crypto.randomUUID() })

test('owner validates identities, text boundaries, parent IDs, internal links and query parameters before writing', async () => {
  const id = crypto.randomUUID()
  const input = message()
  const link = { kind: 'section', section: 'calendar' }
  for (const invalid of [{ actorKind: 'owner' }, { actor: 'producer' }, { requestId: id }, { id }, { threadId: id },
    { unknown: true }, { clientRequestId: 'bad' }, { clientRequestId: undefined }, { body: undefined }, { body: ' \t\n' },
    { body: 'я'.repeat(10001) }, { body: 'x\0y' }, { body: 'x\x1fy' }, { body: 'x\x7f' }, { body: 'x\x85' },
    { replyToRequestId: id, retryOfRequestId: id }, { related: [{ ...link, url: 'https://example.invalid' }] },
    { related: [{ kind: 'section', section: 'https://example.invalid' }] }, { related: [{ kind: 'assistant_request', id }] },
    { related: [{ kind: 'artifact', id }] }, { related: [{ kind: 'analytics' }] }, { related: Array(11).fill(link) }]) {
    await rest(base, { ...input, ...invalid }, 400)
  }
  for (const missing of [{ replyToRequestId: id }, { retryOfRequestId: id }, { related: [{ kind: 'item', id }] }]) {
    await rest(base, { ...input, ...missing }, 404)
  }
  for (const query of ['limit=0', 'limit=101', 'limit=2&limit=2', 'status=unknown', 'threadId=x', 'cursor=bad', 'actor=owner']) {
    await rest(`${base}?${query}`, undefined, 400)
  }
  await rest(`${base}?limit=1`, input, 400)
  await rest(`${base}/${id}`, undefined, 404)
  expect(await rest(base)).toEqual({ requests: [], activeCount: 0, nextCursor: null })
  const item = store.insert({ title: 'План', channel: 'blog' }, 'owner')
  const valid = { ...input, body: '\t\r\n' + 'я'.repeat(9997), related: [link, { kind: 'item', id: item.id }] }
  const row = await send(valid)
  expect(row.sequence).toBe(1)
  expect(await detail(row.id)).toEqual(row)
})

test('submission rolls back request, transition, signal and key together; replay returns current state', async () => {
  const { db } = store
  const input = message()
  db.run(`CREATE TRIGGER reject_key BEFORE INSERT ON request_keys WHEN NEW.namespace='inbox:owner'
    BEGIN SELECT RAISE(ABORT,'rollback'); END`)
  await rest(base, input, 503)
  for (const table of ['assistant_requests', 'assistant_request_transitions', 'assistant_signals', 'request_keys']) {
    expect(db.query(`SELECT * FROM ${table}`).all()).toEqual([])
  }
  db.run('DROP TRIGGER reject_key')
  const row = await send(input)
  expect(await rest(base, input)).toMatchObject({ action: 'unchanged', request: row })
  await rest(base, { ...input, body: 'Другой текст' }, 409)
  await rest(base, { ...input, replyToRequestId: row.id }, 409)
  const { request } = await cancel(row.id, 1)
  expect(await rest(base, input)).toEqual({ request, action: 'unchanged', signalState: 'superseded' })
  expect(db.query('SELECT requestId,state FROM assistant_signals').all()).toEqual([{ requestId: row.id, state: 'superseded' }])
  expect(db.query('SELECT safeReason FROM assistant_request_transitions ORDER BY revision').all()).toEqual([
    { safeReason: 'submitted' }, { safeReason: 'withdrawn' },
  ])
})

for (const limit of ['PER_MINUTE', 'MAX_ACTIVE']) {
  test(`429 ${limit} does not consume a key or block an identical retry`, async () => {
    process.env[`ASSISTANT_REQUESTS_${limit}`] = '1'
    const first = message(), next = message()
    const row = await send(first)
    if (limit === 'PER_MINUTE') await cancel(row.id, 1)
    else await claim(row.id)
    await rest(base, next, 429)
    expect(await rest(base, first)).toMatchObject({ action: 'unchanged', request: { id: row.id } })
    await rest(base, { ...first, body: 'Замена' }, 409)
    if (limit === 'PER_MINUTE') store.db.run("UPDATE assistant_requests SET createdAt='2000-01-01T00:00:00.000Z'")
    else store.db.run("UPDATE assistant_requests SET leaseExpiresAt='2000-01-01T00:00:00.000Z'")
    expect((await send(next)).sequence).toBe(2)
    expect(store.db.query('SELECT id FROM assistant_signals').all()).toHaveLength(2)
  })
}

test('resignal observes cooldown, replaces only pending work and cannot revive a withdrawn request', async () => {
  const { id } = await send()
  const path = `${base}/${id}/resignal`
  await rest(path, { id }, 400)
  await rest(path, {}, 429)
  store.db.run('UPDATE assistant_signals SET createdAt=0')
  expect(await rest(path, {})).toMatchObject({ request: { id, revision: 1, status: 'queued' } })
  expect(store.db.query('SELECT state FROM assistant_signals ORDER BY createdAt').all()).toEqual([{ state: 'superseded' }, { state: 'pending' }])
  await rest(`${base}/${id}/cancel`, { expectedRevision: 0 }, 400)
  expect(await cancel(id, 2, 409)).toHaveProperty('currentRevision', 1)
  expect(await cancel(id, 1)).toMatchObject({ request: { status: 'cancelled', revision: 2, finishedAt: expect.any(String) } })
  await cancel(id, 2, 409)
  await rest(path, {}, 409)
  expect(await producer('claim_assistant_request', { claimKey: 'empty' })).toEqual({ action: 'empty' })
  expect(store.db.query('SELECT id FROM assistant_events').all()).toEqual([])
})

test('simultaneous producer calls grant one lease; the losing wake stays busy on replay', async () => {
  const row = await send()
  const compete = (claimKey: string) => producer('claim_assistant_request', { claimKey })
  const keys = ['wake', 'fallback']
  const results = await Promise.all(keys.map(compete))
  expect(results.map(result => result.action).sort()).toEqual(['busy', 'claimed'])
  const winner = results.findIndex(result => result.action === 'claimed')
  expect(results[winner]).toMatchObject({ request: { id: row.id, attempts: 1, revision: 2 }, leaseId: expect.any(String) })
  expect(results[1 - winner]).toEqual({ action: 'busy' })
  store.db.run("UPDATE assistant_requests SET leaseExpiresAt='2000-01-01T00:00:00.000Z'")
  const retry = await send(message({ retryOfRequestId: row.id }))
  expect(await compete(keys[1 - winner])).toEqual({ action: 'busy' })
  expect(await compete(keys[winner])).not.toHaveProperty('leaseId')
  expect(await compete('fresh')).toMatchObject({ action: 'claimed', request: { id: retry.id } })
})

test('cancelling claimed work fences stale writes and requests a stop only once', async () => {
  const { id } = await send()
  const lease = await claim(id)
  expect(await cancel(id, 1, 409)).toHaveProperty('currentRevision', 2)
  const { request } = await cancel(id, 2)
  expect(request).toMatchObject({ status: 'in_progress', cancellationRequestedAt: expect.any(String), revision: 3, finishedAt: null })
  expect((await cancel(id, 3)).request).toEqual(request)
  await producer('resolve_assistant_request', answer(lease), true)
  expect(await detail(id)).toEqual(request)
  const stopped = await producer('resolve_assistant_request', answer({ ...lease, expectedRevision: 3 }, 'cancelled'))
  expect(await detail(id)).toMatchObject({ status: 'cancelled', revision: 4, response: stopped.event })
  await cancel(id, 4, 409)
})

test('followup and explicit retry are new messages in the same thread, leaving the original replies intact', async () => {
  const first = await send()
  await rest(base, message({ retryOfRequestId: first.id }), 409)
  const question = await producer('resolve_assistant_request', answer(await claim(first.id), 'awaiting_input'))
  expect(question.event).toMatchObject({ category: 'question', status: 'needs_action' })
  await rest(base, message({ retryOfRequestId: first.id }), 409)
  const followup = await send(message({ replyToRequestId: first.id }))
  expect(followup).toMatchObject({ threadId: first.threadId, sequence: 2, retryOfRequestId: null })
  const failed = await producer('resolve_assistant_request', answer(await claim(followup.id), 'failed'))
  const retry = await send(message({ retryOfRequestId: followup.id }))
  expect(retry).toMatchObject({ threadId: first.threadId, sequence: 3, replyToRequestId: null })
  expect(await detail(first.id)).toEqual(question.request)
  expect(await detail(followup.id)).toEqual(failed.request)
  expect((await rest(base)).activeCount).toBe(1)
})

test('owner cursor is newest-first, stable across inserts, bound to filters and never exposes leases', async () => {
  const a = await send(), b = await send(), c = await send(), d = await send()
  const lease = await claim(a.id)
  await cancel(c.id, 1)
  const filter = `threadId=${a.threadId}&status=queued&limit=1`
  const page: InboxPage = await rest(`${base}?${filter}`)
  expect(page).toEqual({ requests: [d], nextCursor: expect.any(String), activeCount: 3 })
  await send()
  const cursor = `cursor=${page.nextCursor}`
  expect(await rest(`${base}?${filter}&${cursor}`)).toEqual({ requests: [b], nextCursor: null, activeCount: 4 })
  await rest(`${base}?status=queued&${cursor}`, undefined, 400)
  await rest(`${base}?threadId=${a.threadId}&status=cancelled&${cursor}`, undefined, 400)
  const current = await detail(a.id)
  expect(current.status).toBe('in_progress')
  const visible = JSON.stringify([current, await rest(base), await rest(health)])
  expect(visible).not.toMatch(/leaseId|leaseExpiresAt|claimedBy|claimKey/)
  expect(visible).not.toContain(lease.leaseId)
})

test('health sweeps expired claims, rejects late replies and tracks queue and last successful response', async () => {
  expect(await rest(health)).toEqual({ queueEnabled: true, signalEnabled: false, lastAcceptedAt: null, degradedReason: null,
    lastClaimedAt: null, lastResponseAt: null, oldestQueuedAt: null, queuedCount: 0, needsReviewCount: 0 })
  const first = await send(), second = await send()
  const lease = await claim(first.id)
  const claimed = await detail(first.id)
  store.db.query('UPDATE assistant_requests SET leaseExpiresAt=? WHERE id=?').run('2000-01-01T00:00:00.000Z', first.id)
  expect(await rest(health)).toMatchObject({ lastClaimedAt: claimed.claimedAt, oldestQueuedAt: second.createdAt, queuedCount: 1, needsReviewCount: 1 })
  await producer('resolve_assistant_request', answer(lease), true)
  expect(await detail(first.id)).toMatchObject({ status: 'needs_review', lastErrorCode: 'LEASE_EXPIRED', response: null })
  const done = await producer('resolve_assistant_request', answer(await claim(second.id)))
  expect(await rest(health)).toMatchObject({ oldestQueuedAt: null, queuedCount: 0, needsReviewCount: 1, lastResponseAt: done.event.createdAt })
  await rest(base, message({ retryOfRequestId: second.id }), 409)
  await send(message({ retryOfRequestId: first.id }))
})

const origin = 'https://blog.example'
const config = { secret, origin, password: 'test-password', token: 'full', producerToken: 'producer', apiToken: 'direct', local: false }
function gateway() {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => app.handle(req) })
  const bff = createBff({ ...config, api: server.url.origin })
  function request(path: string, token?: string, data?: object, extra: Record<string, string> = {}) {
    return bff(new Request(origin + path, { method: data ? 'POST' : 'GET', body: JSON.stringify(data), headers: {
      ...headers, 'x-pero-actor': 'owner', ...(token && { authorization: `Bearer ${token}` }), ...extra,
    } }))
  }
  return { request, close: () => server.stop(true) }
}

test('only an owner session can access all inbox REST routes; neither full MCP nor API_TOKEN grants inbox tools', async () => {
  const { request, close } = gateway()
  try {
    const browser = { origin, 'x-pero': '1' }
    const login = await request('/api/session', undefined, { password: config.password }, browser)
    expect(login.status).toBe(200)
    const session = { ...browser, cookie: login.headers.get('set-cookie')!.split(';')[0] }
    expect((await request(base, undefined, message(), { ...session, origin: 'https://other.invalid' })).status).toBe(403)
    const saved = await request(base, undefined, message(), session)
    expect(saved.status).toBe(201)
    const { request: row } = await saved.json()
    for (const { path, method } of Object.values(inboxRoutes)) {
      const target = path.replace(':id', row.id)
      const data = method === 'GET' ? undefined : target === base ? message() : target.endsWith('/cancel') ? { expectedRevision: 1 } : {}
      expect((await api(target, data, 'owner', false)).status).toBe(401)
      for (const role of ['producer', 'admin', null]) expect((await api(target, data, role)).status).toBe(403)
      expect((await request(target, undefined, data)).status).toBe(401)
      expect((await request(target, config.producerToken, data)).status).toBe(401)
      expect((await request(target, config.apiToken, data, session)).status).toBe(403)
    }
    const list = await request('/mcp', config.token, { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} })
    const names = (await list.json()).result.tools.map((tool: { name: string }) => tool.name)
    expect(names).toContain('get_assistant_event')
    for (const name of Object.keys(inboxScopes) as InboxOperation[]) {
      expect(names).not.toContain(name)
      const call = rpc(name, { claimKey: 'forged' })
      for (const res of [await api('/mcp', call), await request('/mcp', config.token, call)]) {
        expect((await res.json()).result).toMatchObject({ isError: true, structuredContent: { code: 'FORBIDDEN' } })
      }
      expect((await request('/mcp', config.apiToken, call)).status).toBe(401)
    }
    expect((await rest(base)).requests).toEqual([row])
  } finally { close() }
})

test('API_TOKEN retains V3 event access without leaking inbox replies through detail, filters, counts or cutoff', async () => {
  const { request, close } = gateway()
  try {
    const direct = (path: string, input?: object) => request(path, config.apiToken, input)
    const publicEvent = { category: 'sync', title: 'Сверка', body: 'Обычное событие', idempotencyKey: 'sync' }
    const { event } = await (await direct(events, publicEvent)).json()
    const before = await (await direct(events)).json()
    expect(before).toMatchObject({ events: [event], unreadCount: 1, cutoff: 1 })
    const row = await send()
    const reply = await producer('resolve_assistant_request', answer(await claim(row.id)))
    const path = `${events}/${reply.event.id}`
    expect(await rest(path)).toMatchObject({ event: reply.event })
    expect(await rest(events)).toMatchObject({ unreadCount: 2, cutoff: 2 })
    expect(await (await direct(events)).json()).toEqual(before)
    expect(await (await direct(`${events}/${event.id}`)).json()).toMatchObject({ event })
    for (const query of [`operationId=${encodeURIComponent(reply.event.operationId)}`, `search=${encodeURIComponent(reply.event.body)}`]) {
      expect(await (await direct(`${events}?${query}`)).json()).toEqual({ ...before, events: [] })
    }
    expect((await direct(path)).status).toBe(403)
    for (const action of ['read', 'unread']) expect((await direct(`${path}/${action}`, {})).status).toBe(403)
    expect((await direct(`${events}/read-all`, { cutoff: 2 })).status).toBe(403)
    expect((await direct(events, { ...publicEvent, operationId: reply.event.operationId, idempotencyKey: 'forge' })).status).toBe(400)
    expect((await rest(events)).unreadCount).toBe(2)
  } finally { close() }
})

test('lost responses after commit: reopen SQLite and replay POST, claim, progress and resolve exactly once', async () => {
  dir = mkdtempSync(join(tmpdir(), 'pero-inbox-'))
  const path = join(dir, 'replay.sqlite')
  const restart = () => { store.close(); open(path) }
  restart()
  store.db.run(`INSERT INTO push_subscriptions(id,endpoint,p256dh,auth,label,createdAt,lastCheckedAt,active,sinceSeq)
    VALUES('mock','mock','mock','mock','mock','mock','mock',1,0)`)
  const input = message()
  expect((await api(base, input)).status).toBe(201)
  restart()
  const saved = await rest(base, input)
  expect(saved).toMatchObject({ action: 'unchanged', request: { sequence: 1, status: 'queued' } })
  const id = saved.request.id
  const claimInput = { claimKey: 'wake', requestId: id }
  const claimed = await producer('claim_assistant_request', claimInput)
  restart()
  const replay = await producer('claim_assistant_request', claimInput)
  expect(replay).toEqual({ ...claimed, action: 'unchanged' })
  const lease = { id, leaseId: replay.leaseId, expectedRevision: 2 }
  const progress = { ...lease, progressText: 'Сверяю', idempotencyKey: 'progress' }
  const updated = await producer('update_assistant_request_progress', progress)
  restart()
  expect(await producer('update_assistant_request_progress', progress)).toEqual({ ...updated, action: 'unchanged' })
  await producer('update_assistant_request_progress', { ...progress, progressText: 'Другой ход' }, true)
  const result = answer({ ...lease, expectedRevision: 3 })
  const done = await producer('resolve_assistant_request', result)
  expect(done).toMatchObject({ action: 'created', pushQueuedCount: 1, request: { revision: 4, attempts: 1, status: 'completed' } })
  restart()
  expect(await producer('resolve_assistant_request', result)).toEqual({ ...done, action: 'unchanged', pushQueuedCount: 0 })
  await producer('resolve_assistant_request', { ...result, body: 'Другой ответ' }, true)
  expect(await rest(base, input)).toMatchObject({ action: 'unchanged', request: done.request })
  expect(await producer('claim_assistant_request', claimInput)).not.toHaveProperty('leaseId')
  expect(store.db.query('SELECT id FROM assistant_requests').all()).toEqual([{ id }])
  expect(store.db.query('SELECT requestId FROM assistant_signals').all()).toEqual([{ requestId: id }])
  expect(store.db.query('SELECT revision FROM assistant_request_transitions ORDER BY revision').all()).toEqual([1, 2, 3, 4].map(revision => ({ revision })))
  expect(store.db.query('SELECT id FROM assistant_events').all()).toEqual([{ id: done.event.id }])
  expect(store.db.query('SELECT eventId FROM push_outbox').all()).toEqual([{ eventId: done.event.id }])
})
