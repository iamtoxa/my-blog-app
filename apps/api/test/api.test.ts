import { afterEach, beforeEach, expect, test } from 'bun:test'
import type { Item, ItemInput } from '@blog/shared'
import { CallToolResultSchema, InitializeResultSchema, ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { createApp } from '../src/app'
import { openStore, type Store } from '../src/store'

const secret = 'test-secret'
const bearer = `Bearer ${secret}`
const idea: ItemInput = {
  title: 'Идея', notes: 'Текст', channel: 'telegram', date: null, time: null, status: 'draft',
}
const publication: ItemInput = {
  ...idea, title: 'Публикация', channel: 'vk', date: '2028-02-29', time: '23:59', status: 'planned',
}

let store: Store
let app: ReturnType<typeof createApp>

beforeEach(() => {
  store = openStore(':memory:')
  app = createApp(store, secret)
})

afterEach(() => store.close())

function request(method: string, path: string, body?: unknown, auth = bearer) {
  const headers = new Headers({
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
  })
  if (auth) headers.set('Authorization', auth)
  return app.handle(new Request(`http://localhost${path}`, {
    method, headers, body: typeof body === 'string' ? body : JSON.stringify(body),
  }))
}

async function expectError(response: Response, status: number) {
  expect(response.status).toBe(status)
  expect(await response.json()).toEqual({ error: expect.stringMatching(/[А-Яа-яЁё]/) })
}

test('only GET /health is public; auth runs before parsing REST and MCP bodies', async () => {
  expect((await request('GET', '/health', undefined, '')).status).toBe(200)
  for (const [method, path] of [
    ['POST', '/health'], ['GET', '/api/items'], ['POST', '/api/items'],
    ['PUT', '/api/items/id'], ['DELETE', '/api/items/id'],
    ['POST', '/mcp'], ['GET', '/mcp'], ['DELETE', '/mcp'],
  ] as const) {
    await expectError(await request(method, path, method === 'POST' ? '{' : undefined, ''), 401)
  }
  await expectError(await request('GET', '/api/items', undefined, 'Bearer wrong-token'), 401)
  await expectError(await request('POST', '/mcp', {}, secret), 401)
  expect(() => createApp(store, '  ')).toThrow('API_SECRET')
})

test('REST returns newest first, replaces an idea in place and deletes without a body', async () => {
  expect(await (await request('GET', '/api/items')).json()).toEqual([])
  const response = await request('POST', '/api/items', idea)
  expect(response.status).toBe(201)
  const first = await response.json() as Item
  expect(first).toEqual({ ...idea, id: expect.any(String), createdAt: expect.any(String) })
  const second = await (await request('POST', '/api/items', publication)).json()
  const path = `/api/items/${first.id}`
  const moved = { ...first, ...publication, time: null }
  const update = await request('PUT', path, { ...publication, time: null })
  expect(update.status).toBe(200)
  expect(await update.json()).toEqual(moved)
  expect(await (await request('GET', '/api/items')).json()).toEqual([second, moved])
  expect(await (await request('PUT', path, idea)).json()).toEqual(first)
  const deleted = await request('DELETE', path)
  expect(deleted.status).toBe(204)
  expect(await deleted.text()).toBe('')
  await expectError(await request('DELETE', path), 404)
  await expectError(await request('PUT', path, idea), 404)
  expect(await (await request('GET', '/api/items')).json()).toEqual([second])
})

test('invalid inputs never change the store; field limits are inclusive', async () => {
  const limits = { ...idea, title: 'я'.repeat(140), notes: 'x'.repeat(10000) }
  const saved = await (await request('POST', '/api/items', limits)).json() as Item
  expect(saved).toMatchObject(limits)
  await expectError(await request('POST', '/api/items', '{'), 400)
  for (const invalid of [
    {}, { ...idea, title: '  ' }, { ...idea, title: 'x'.repeat(141) },
    { ...idea, notes: 'x'.repeat(10001) }, { ...idea, channel: 'other' },
    { ...idea, time: '12:00' }, { ...idea, status: 'published' }, { ...idea, id: saved.id },
    { ...publication, status: 'unknown' }, { ...publication, date: '2027-02-29' },
    { ...publication, date: '2028-4-1' }, { ...publication, time: '24:00' },
    { ...publication, time: '00:60' }, { ...publication, time: '12:30Z' },
  ]) {
    await expectError(await request('POST', '/api/items', invalid), 400)
    await expectError(await request('PUT', `/api/items/${saved.id}`, invalid), 400)
  }
  expect(await (await request('GET', '/api/items')).json()).toEqual([saved])
})

async function rpc(method: string, params: object) {
  const response = await request('POST', '/mcp', { jsonrpc: '2.0', id: 1, method, params })
  expect(response.status).toBe(200)
  expect(response.headers.get('content-type')).toContain('application/json')
  expect(response.headers.has('mcp-session-id')).toBe(false)
  const message = await response.json() as { jsonrpc: string; id: number; result: unknown }
  expect(message).toMatchObject({ jsonrpc: '2.0', id: 1 })
  return message.result
}

async function call(name: string, args: object = {}) {
  return CallToolResultSchema.parse(await rpc('tools/call', { name, arguments: args }))
}

test('MCP initializes without a session and advertises both sets of tools', async () => {
  const init = InitializeResultSchema.parse(await rpc('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' },
  }))
  expect(init.capabilities.tools).toBeDefined()
  const notification = await request('POST', '/mcp', { jsonrpc: '2.0', method: 'notifications/initialized' })
  expect(notification.status).toBe(202)
  const { tools } = ListToolsResultSchema.parse(await rpc('tools/list', {}))
  expect(tools.map(tool => tool.name)).toEqual(expect.arrayContaining([
    'create_idea', 'create_publication', 'delete_idea', 'delete_publication', 'get_idea',
    'get_publication', 'list_ideas', 'list_publications', 'schedule_idea', 'unschedule_publication',
    'update_idea', 'update_publication',
  ]))
  for (const method of ['GET', 'DELETE']) {
    const response = await request(method, '/mcp')
    expect(response.status).toBe(405)
    expect(response.headers.get('allow')).toBe('POST')
  }
})

test('MCP CRUD is scoped by kind and shares REST state across independent requests', async () => {
  const created = await call('create_idea', { title: idea.title, channel: idea.channel })
  const first = created.structuredContent?.item as Item
  expect(first).toMatchObject({ ...idea, notes: '' })
  const ref = { id: first.id }
  expect((await call('get_idea', ref)).structuredContent).toEqual({ item: first })
  expect((await call('update_idea', { ...ref, notes: idea.notes })).structuredContent)
    .toEqual({ item: { ...first, ...idea } })
  expect((await call('list_ideas')).structuredContent).toEqual({ items: [{ ...first, ...idea }] })
  expect((await call('list_publications')).structuredContent).toEqual({ items: [] })
  expect((await call('delete_publication', ref)).isError).toBe(true)
  expect((await call('delete_idea', ref)).structuredContent).toEqual({ ...ref, deleted: true })

  const second = (await call('create_publication', publication)).structuredContent?.item as Item
  const key = { id: second.id }
  expect((await call('get_publication', key)).structuredContent).toEqual({ item: second })
  expect((await call('update_idea', { ...key, title: 'Ошибка' })).isError).toBe(true)
  const edited = { ...second, time: null, status: 'published' }
  expect((await call('update_publication', { ...key, time: null, status: 'published' })).structuredContent)
    .toEqual({ item: edited })
  expect((await request('GET', '/api/items')).status).toBe(200)
  expect(await (await request('GET', '/api/items')).json()).toEqual([edited])
  expect((await call('delete_publication', key)).structuredContent).toEqual({ ...key, deleted: true })
  expect((await call('get_publication', key)).isError).toBe(true)

  const saved = await (await request('POST', '/api/items', idea)).json() as Item
  const moved = await (await request('PUT', `/api/items/${saved.id}`, publication)).json()
  expect((await call('get_idea', { id: saved.id })).isError).toBe(true)
  expect((await call('list_publications')).structuredContent).toEqual({ items: [moved] })
})

test('MCP can move a record in both directions without copying it', async () => {
  const saved = await (await request('POST', '/api/items', idea)).json() as Item
  const ref = { id: saved.id }
  const slot = { date: '2027-01-03', time: '10:15' }
  expect((await call('schedule_idea', { ...ref, ...slot })).structuredContent)
    .toEqual({ item: { ...saved, ...slot, status: 'planned' } })
  expect((await call('schedule_idea', { ...ref, ...slot })).isError).toBe(true)
  expect((await call('unschedule_publication', ref)).structuredContent).toEqual({ item: saved })
  expect(await (await request('GET', '/api/items')).json()).toEqual([saved])
})

test('MCP rejects invalid tool arguments without mutating items', async () => {
  const saved = await (await request('POST', '/api/items', publication)).json() as Item
  for (const [name, args] of [
    ['create_idea', { title: ' ', channel: 'blog' }],
    ['create_idea', { title: 'Тема', channel: 'blog', date: publication.date }],
    ['create_publication', { ...publication, date: '2027-02-29' }],
    ['create_publication', { ...publication, time: '9:30' }],
    ['update_publication', { id: saved.id }],
    ['update_publication', { id: saved.id, date: null }],
    ['update_publication', { id: saved.id, notes: 'x'.repeat(10001) }],
  ] as const) {
    expect((await call(name, args)).isError).toBe(true)
  }
  expect(await (await request('GET', '/api/items')).json()).toEqual([saved])
})
