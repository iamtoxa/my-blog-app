import { expect, test } from 'bun:test'
import { createBff } from './bff'

const origin = 'https://blog.example'
const config = { secret: 'private', token: 'legacy', password: 'owner', origin, local: false,
  producerToken: 'producer', apiToken: 'direct' }

test('BFF constructs trusted roles, separates tokens, preserves filters and blocks unlisted paths and methods', async () => {
  let requests = 0
  const api = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(req) {
    requests++
    expect(req.headers.get('authorization')).toBe('Bearer private')
    expect(req.headers.has('cookie')).toBe(false)
    return Response.json({ role: req.headers.get('x-pero-actor'), search: new URL(req.url).search })
  } })
  try {
    const bff = createBff({ ...config, api: api.url.origin })
    const send = (path: string, token?: string, method = 'GET', body?: object) => bff(new Request(origin + path, {
      method, headers: { authorization: token ? `Bearer ${token}` : '', 'x-pero-actor': 'owner', cookie: 'pero=fake',
        'content-type': 'application/json' }, body: JSON.stringify(body),
    }))
    const list = '/api/v2/items'
    for (const key of [undefined, 'private', 'legacy', 'producer']) expect((await send(list, key)).status).toBe(401)
    expect((await send('/api/docs')).status).toBe(401)
    expect((await send('/api/docs', 'direct')).status).toBe(401)
    expect((await send('/api/v2/settings', 'direct', 'PATCH', {})).status).toBe(403)
    expect((await send('/api/v2/anything', 'direct')).status).toBe(404)
    expect((await send(list, 'direct', 'DELETE')).status).toBe(404)
    expect((await send(list + '?redirect=x', 'direct')).status).toBe(400)
    expect((await send('/mcp', 'direct', 'POST', {})).status).toBe(401)
    const id = crypto.randomUUID()
    for (const [method, target] of [['GET', 'push/config'], ['GET', 'push/subscriptions'], ['POST', 'push/test'],
      ['PATCH', 'notification-settings'], ['POST', `events/${id}/read`], ['POST', 'events/read-all'], ['GET', `artifacts/${id}/file`],
      ['DELETE', `push/subscriptions/${id}`], ['GET', 'requests'], ['POST', 'requests'], ['GET', `requests/${id}`],
      ['GET', 'requests/integration/status'], ['POST', `requests/${id}/cancel`], ['POST', `requests/${id}/resignal`]]) {
      expect((await send('/api/v2/assistant/' + target, 'direct', method)).status).toBe(403)
      expect((await send('/api/v2/assistant/' + target, undefined, method)).status).toBe(401)
    }
    const call = (name: string) => send('/mcp', 'producer', 'POST', { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name } })
    for (const name of ['delete_idea', 'archive_item', 'update_blog_settings', 'mark_assistant_event_read', 'send_push', 'unknown']) {
      expect(await (await call(name)).json()).toMatchObject({ result: { isError: true, structuredContent: { code: 'FORBIDDEN' } } })
    }
    for (const name of ['list_assistant_requests', 'get_assistant_request', 'claim_assistant_request',
      'update_assistant_request_progress', 'resolve_assistant_request']) {
      const denied = await send('/mcp', 'legacy', 'POST', { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name } })
      expect(await denied.json()).toMatchObject({ result: { isError: true, structuredContent: { code: 'FORBIDDEN' } } })
    }
    expect(requests).toBe(0)
    const search = '?search=%D0%AF&excludeDecisions=deferred&excludeDecisions=rejected&limit=1'
    expect(await (await send(list + search, 'direct')).json()).toEqual({ role: 'producer', search })
    expect(await (await call('get_item_v2')).json()).toMatchObject({ role: 'producer' })
    expect(await (await send('/mcp', 'legacy', 'POST', {})).json()).toMatchObject({ role: 'owner' })
    expect(requests).toBe(3)
    expect(() => createBff({ ...config, api: api.url.origin, producerToken: config.token })).toThrow()
  } finally { api.stop(true) }
})

test('independent limits for API and MCP keys do not expose credentials', async () => {
  const bff = createBff({ ...config, api: origin })
  const blocked = () => bff(new Request(origin + '/api/v2/settings', { method: 'PATCH', headers: { authorization: 'Bearer direct' } }))
  for (let i = 0; i < 240; i++) expect((await blocked()).status).toBe(403)
  const limited = await blocked()
  expect(limited.status).toBe(429)
  expect(limited.headers.has('retry-after')).toBe(true)
  expect((await bff(new Request(origin + '/mcp', { method: 'POST', headers: { authorization: 'Bearer producer' } }))).status).toBe(400)
})
