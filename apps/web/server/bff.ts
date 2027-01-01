import { timingSafeEqual } from 'node:crypto'

export type Config = { api: string; secret: string; token: string; password: string; origin: string; local: boolean }
const ttl = 7 * 86400
const problem = (status: number, error: string) => Response.json({ error }, { status })

function equal(value: string, expected: string) {
  const a = Buffer.from(value)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function createBff(config: Config) {
  const { api, secret, token, password, origin, local } = config
  if (!secret || !token || (!password && !local)) throw new Error('Задайте API_SECRET, MCP_TOKEN и APP_PASSWORD')
  const publicUrl = new URL(origin)
  const sessions = new Map<string, number>()
  let failures = 0
  let resetAt = 0
  const cookie = (key: string, age: number) => `pero=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}` +
    (publicUrl.protocol === 'https:' ? '; Secure' : '')

  async function proxy(req: Request, path: string) {
    const headers = new Headers({ authorization: `Bearer ${secret}` })
    for (const name of ['accept', 'content-type', 'mcp-protocol-version']) {
      const value = req.headers.get(name)
      if (value) headers.set(name, value)
    }
    try {
      const res = await fetch(api + path, {
        method: req.method, headers, body: req.body ? await req.arrayBuffer() : undefined,
        redirect: 'error', signal: AbortSignal.timeout(10000),
      })
      const outgoing = new Headers({ 'cache-control': 'no-store' })
      for (const key of ['content-type', 'allow', 'mcp-protocol-version']) {
        const value = res.headers.get(key)
        if (value) outgoing.set(key, value)
      }
      return new Response(res.body, { status: res.status, headers: outgoing })
    } catch {
      return problem(502, 'Нет связи с сервером блога')
    }
  }

  return async (req: Request) => {
    const path = new URL(req.url).pathname
    const method = req.method
    const source = req.headers.get('origin')
    if (source && source !== publicUrl.origin && !(local && source === origin.replace('localhost', '127.0.0.1'))) {
      return problem(403, 'Недопустимый источник')
    }
    if (path === '/mcp') {
      if (!equal(req.headers.get('authorization') ?? '', `Bearer ${token}`)) {
        return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } })
      }
      return proxy(req, path)
    }
    if (local && !['localhost', '127.0.0.1'].includes(new URL(req.url).hostname)) return problem(403, 'Только локальный доступ')
    if (method !== 'GET' && (!source || req.headers.get('x-pero') !== '1')) return problem(403, 'Недопустимый запрос')
    const key = req.headers.get('cookie')?.match(/(?:^|;\s*)pero=([^;]+)/)?.[1] ?? ''
    const now = Date.now()
    const authenticated = !password || (sessions.get(key) ?? 0) > now
    if (path === '/api/session') {
      if (method === 'GET') return Response.json({ authenticated, protected: !!password })
      if (method === 'DELETE') {
        sessions.delete(key)
        return new Response(null, { status: 204, headers: { 'set-cookie': cookie('', 0) } })
      }
      if (method !== 'POST' || !password) return problem(405, 'Метод недоступен')
      if (now >= resetAt) { failures = 0; resetAt = now + 60000 }
      if (failures >= 10) return problem(429, 'Слишком много попыток. Попробуйте через минуту.')
      const data = await req.json().catch(() => null)
      if (typeof data?.password !== 'string' || !equal(data.password, password)) {
        failures++
        return problem(401, 'Неверный пароль')
      }
      for (const [id, expires] of sessions) if (expires <= now) sessions.delete(id)
      const id = crypto.randomUUID()
      sessions.set(id, now + ttl * 1000)
      return Response.json({ authenticated: true, protected: true }, { headers: { 'set-cookie': cookie(id, ttl) } })
    }
    if (!authenticated) return problem(401, 'Войдите в блог')
    if (path === '/api/items' || /^\/api\/items\/[a-f0-9-]{36}$/.test(path)) return proxy(req, path)
    return problem(404, 'Не найдено')
  }
}
