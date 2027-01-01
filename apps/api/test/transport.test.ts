import { beforeEach, afterEach, test, expect } from 'bun:test'
import { canProduce, inboxRoutes, inboxScopes, legacyScopes, reviewRoutes, routes } from '@blog/shared'
import { createApp } from '../src/app'
import { contracts, producerContracts } from '../src/contracts'
import { openStore, type Store } from '../src/store'
import { CallToolResultSchema, ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js'

let store: Store
let app: ReturnType<typeof createApp>
const secret = crypto.randomUUID()
beforeEach(() => {
  store = openStore(':memory:')
  app = createApp(store, secret)
})
afterEach(() => store.close())
function send(method: string, path: string, data?: object, actor = 'producer') {
  return app.handle(new Request('http://localhost' + path, { method, headers: {
    'content-type': 'application/json', 'accept': 'application/json, text/event-stream',
    'x-pero-actor': actor, authorization: `Bearer ${secret}`,
  }, body: JSON.stringify(data) }))
}
async function rpc(method: string, params: object, actor = 'producer') {
  const res = await send('POST', '/mcp', { jsonrpc: '2.0', id: 8, method, params }, actor)
  expect(res.status).toBe(200)
  const raw = await res.text()
  expect(raw).not.toContain(secret)
  return JSON.parse(raw).result
}
async function call(name: string, args: object) {
  const result = CallToolResultSchema.parse(await rpc('tools/call', { name, arguments: args }))
  expect(result.content[0]).toMatchObject({ type: 'text', text: JSON.stringify(result.structuredContent) })
  return result
}

test('assistant producer MCP/REST share state but not owner privileges', async () => {
  const args = { title: 'Вопрос', category: 'question', body: 'Какой вариант?', idempotencyKey: 'q1' }
  const created = (await call('create_assistant_event', args)).structuredContent as { event: { id: string } }
  const path = '/api/v2/assistant/'
  const id = created.event.id
  expect(await (await send('POST', path + 'events', args)).json()).toMatchObject({ action: 'unchanged', event: { id, actorKind: 'producer' } })
  expect((await call('create_assistant_event', { ...args, actorKind: 'owner' })).isError).toBe(true)
  for (const [method, target] of [['GET', 'push/config'], ['GET', 'push/subscriptions'], ['POST', 'push/test'], ['GET', 'notification-settings'],
    ['POST', `events/${id}/read`], ['POST', 'events/read-all'], ['GET', `artifacts/${id}/file`], ['DELETE', `push/subscriptions/${id}`]]) {
    expect((await send(method, path + target)).status).toBe(403)
  }
  expect((await call('send_push', {})).structuredContent).toMatchObject({ code: 'FORBIDDEN' })
  expect((await send('POST', path + `events/${id}/read`, {}, 'owner')).status).toBe(200)
  expect(await (await send('GET', path + 'events?unread=false')).json()).toMatchObject({ unreadCount: 0, events: [{ id }] })
  expect((await call('get_assistant_event', { id })).structuredContent).toMatchObject({ event: { readAt: expect.any(String) } })
})

test('catalog, generated JSON Schema, permissions and OpenAPI agree', async () => {
  const all = ListToolsResultSchema.parse(await rpc('tools/list', {}, 'owner')).tools
  const producer = ListToolsResultSchema.parse(await rpc('tools/list', {})).tools
  expect(all.map(t => t.name).sort()).toEqual([...Object.keys(routes), ...Object.keys(legacyScopes)].sort())
  expect(producer.map(t => t.name)).toEqual([...all.map(t => t.name).filter(canProduce), ...Object.keys(inboxScopes)])
  expect(producer).toHaveLength(46)
  expect(producerContracts).toHaveLength(5)
  for (const tool of producerContracts) {
    expect(tool.rest).toBeNull()
    expect(tool.inputSchema.additionalProperties).toBe(false)
    expect(tool.annotations).toMatchObject({ readOnlyHint: tool.scope === 'assistant:requests_read', destructiveHint: false, idempotentHint: true })
    expect(producer.find(t => t.name === tool.name)?.inputSchema).toEqual(tool.inputSchema)
    expect(await rpc('tools/call', { name: tool.name, arguments: {} }, 'owner')).toMatchObject({ isError: true, structuredContent: { code: 'FORBIDDEN' } })
  }
  expect(contracts).toHaveLength(36)
  expect(await Bun.file(new URL('../../../docs/mcp-v2-tools.json', import.meta.url)).json()).toEqual(JSON.parse(JSON.stringify([...contracts, ...producerContracts])))
  const spec = await (await send('GET', '/api/v2/openapi.json')).json()
  expect(spec.openapi).toBe('3.1.0')
  const ownerSpec = await (await send('GET', '/api/v2/openapi.json', undefined, 'owner')).json()
  for (const { path, method } of [...Object.values(inboxRoutes), ...Object.values(reviewRoutes)]) {
    const url = path.replace(/:(\w+)/g, '{$1}')
    expect(spec.paths[url]).toBeUndefined()
    expect(ownerSpec.paths[url][method.toLowerCase()].security).toEqual([{ session: [] }])
  }
  for (const contract of contracts) {
    expect(contract.inputSchema.additionalProperties).toBe(false)
    expect(contract.annotations?.readOnlyHint).toBe(contract.rest.method === 'GET')
    expect(all.find(t => t.name === contract.name)?.inputSchema).toEqual(contract.inputSchema)
    const path = contract.rest.path.replace(/:(\w+)/g, '{$1}')
    expect(!!spec.paths[path]?.[contract.rest.method.toLowerCase()]).toBe(contract.producer)
  }
})

test('the API refuses direct forbidden calls even when the BFF is not running', async () => {
  for (const name of ['delete_idea', 'delete_publication', 'upsert_topic', 'archive_item', 'restore_item',
    'correct_publication', 'update_blog_settings', 'grant_permissions', 'constructor']) {
    expect(await call(name, {})).toMatchObject({ isError: true, structuredContent: { code: 'FORBIDDEN' } })
  }
  expect((await send('PATCH', '/api/v2/settings', { changes: { name: 'X' } })).status).toBe(403)
  expect((await send('GET', '/api/items')).status).toBe(403)
  expect((await send('GET', '/api/v2/items', undefined, 'admin')).status).toBe(403)
  expect(store.settings().name).toBe('Перо')
})

test('REST and MCP share server identity, idempotency, revisions and search', async () => {
  const draft = { title: 'Монтаж', channel: 'instagram', script: 'Сцена 1', idempotencyKey: crypto.randomUUID() }
  const { item } = await (await send('POST', '/api/v2/items', draft)).json()
  expect(item).toMatchObject({ revision: 1, origin: 'producer' })
  expect((await call('create_item_v2', draft)).structuredContent).toMatchObject({ created: false, item })
  const path = '/api/v2/items/' + item.id
  const note = { itemId: item.id, body: 'ТЁПЛЫЙ Частный Кадр' }
  expect(await call('append_item_comment', { ...note, authorKind: 'owner' })).toMatchObject({ isError: true, structuredContent: { code: 'INVALID_ARGUMENT' } })
  expect((await call('append_item_comment', note)).structuredContent).toMatchObject({ comment: { authorKind: 'producer' } })
  const update = { expectedRevision: 1, changes: { priority: 'urgent' } }
  expect((await send('PATCH', path, update, 'owner')).status).toBe(200)
  expect(await call('update_item_v2', { id: item.id, ...update })).toMatchObject({ isError: true, structuredContent: { code: 'CONFLICT', currentRevision: 2 } })
  const stale = await send('PATCH', path, update)
  expect(stale.status).toBe(409)
  expect(await stale.json()).toMatchObject({ code: 'CONFLICT', currentRevision: 2 })
  const query = new URLSearchParams({ kind: 'idea', search: 'тёплый', archived: 'false', limit: '1' })
  const list = await (await send('GET', '/api/v2/items?' + query + '&excludeDecisions=rejected&excludeDecisions=deferred')).json()
  expect(list.items).toHaveLength(1)
  expect(list.items[0].script).toBeUndefined()
  expect(await (await send('GET', path)).json()).toMatchObject({ item: { script: draft.script, revision: 2 }, experiments: [] })
  for (const bad of ['?limit=0', '?limit=10&limit=1', '?includeSecrets=true', '?archived=0']) {
    expect((await send('GET', '/api/v2/items' + bad)).status).toBe(400)
  }
  expect((await send('PATCH', path, { id: crypto.randomUUID(), ...update })).status).toBe(400)
  expect((await send('GET', '/api/v2/items/' + crypto.randomUUID())).status).toBe(404)
})
