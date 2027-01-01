import { expect, test } from 'bun:test'
import { createBff } from './bff'

const origin = 'https://blog.example'
const config = { secret: 'private', token: 'external', password: 'password', origin, local: false }
const headers = { origin, 'x-pero': '1', 'content-type': 'application/json' }

test('BFF keeps browser, MCP and internal credentials separate and checks origin', async () => {
  const api = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch(req) {
    return Response.json({ auth: req.headers.get('authorization'), cookie: req.headers.get('cookie'), path: new URL(req.url).pathname })
  } })
  try {
    const bff = createBff({ ...config, api: api.url.origin })
    const send = (path: string, init?: RequestInit) => bff(new Request(origin + path, init))
    expect((await send('/api/items')).status).toBe(401)
    expect((await send('/api/session', { method: 'POST', headers, body: '{}' })).status).toBe(401)
    const login = await send('/api/session', { method: 'POST', headers, body: JSON.stringify({ password: config.password }) })
    const cookie = login.headers.get('set-cookie')!
    expect(cookie).toContain('HttpOnly')
    expect(cookie).toContain('Secure')
    const auth = { ...headers, cookie: cookie.split(';')[0] }
    expect(await (await send('/api/items', { headers: auth })).json()).toEqual({ auth: 'Bearer private', path: '/api/items', cookie: null })
    expect((await send('/api/items', { method: 'POST', headers: { ...auth, origin: 'https://bad.example' } })).status).toBe(403)
    expect((await send('/api/other', { headers: auth })).status).toBe(404)
    expect((await send('/mcp', { method: 'POST', headers: auth })).status).toBe(401)
    expect(await (await send('/mcp', { method: 'POST', headers: { authorization: 'Bearer external' } })).json()).toEqual({ auth: 'Bearer private', path: '/mcp', cookie: null })
    expect((await send('/api/session', { method: 'DELETE', headers: auth })).status).toBe(204)
    expect((await send('/api/items', { headers: auth })).status).toBe(401)
  } finally { api.stop(true) }
})
