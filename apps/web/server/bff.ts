import { timingSafeEqual } from 'node:crypto'
import { canProduce, isInboxOperation, matchRoute, ownerRoute, producerScopes } from '@blog/shared'

export type Config = { api: string; secret: string; token: string; password: string; origin: string; local: boolean; producerToken?: string; apiToken?: string }
const ttl = 7 * 86400
const problem = (status: number, error: string) => Response.json({ error, message: error,
  code: ({ 401: 'UNAUTHENTICATED', 403: 'FORBIDDEN', 404: 'NOT_FOUND', 502: 'UNAVAILABLE' } as Record<number, string>)[status] ?? 'INVALID_ARGUMENT',
}, { status })

function equal(value: string, expected: string) {
  const a = Buffer.from(value)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

export function createBff(config: Config) {
  const { api, secret, token, password, origin, local } = config
  if (!secret || !token || (!password && !local)) throw new Error('Задайте API_SECRET, MCP_TOKEN и APP_PASSWORD')
  const credentials = [secret, token, config.producerToken, config.apiToken].filter(Boolean)
  if (new Set(credentials).size !== credentials.length) throw new Error('Служебные токены должны различаться')
  const publicUrl = new URL(origin)
  const sessions = new Map<string, number>()
  const windows = new Map<string, { until: number; count: number }>()
  function rateLimit(key: string) {
    const now = Date.now()
    let bucket = windows.get(key)
    if (!bucket || bucket.until <= now) {
      bucket = { until: now + 60000, count: 0 }
      windows.set(key, bucket)
    }
    if (++bucket.count > 240) return Response.json({ code: 'UNAVAILABLE', error: 'Слишком много запросов' }, {
      status: 429, headers: { 'retry-after': String(Math.ceil((bucket.until - now) / 1000)) },
    })
  }
  let failures = 0
  let resetAt = 0
  const cookie = (key: string, age: number) => `pero=${key}; HttpOnly; SameSite=Strict; Path=/; Max-Age=${age}` +
    (publicUrl.protocol === 'https:' ? '; Secure' : '')

  async function proxy(req: Request, path: string, actor: 'producer' | 'owner' = 'owner') {
    const headers = new Headers({ authorization: `Bearer ${secret}`, 'x-pero-actor': actor })
    for (const name of ['accept', 'content-type', 'mcp-protocol-version']) {
      const value = req.headers.get(name)
      if (value) headers.set(name, value)
    }
    try {
      const res = await fetch(api + path, {
        method: req.method, headers, body: req.body ? await req.arrayBuffer() : undefined,
        redirect: 'error', signal: AbortSignal.timeout(path.split('?')[0].endsWith('/file') ? 120000 : 10000),
      })
      const outgoing = new Headers({ 'cache-control': 'no-store' })
      for (const key of ['content-type', 'content-disposition', 'x-content-type-options', 'allow', 'mcp-protocol-version', 'retry-after']) {
        const value = res.headers.get(key)
        if (value) outgoing.set(key, value)
      }
      return new Response(res.body, { status: res.status, headers: outgoing })
    } catch {
      return problem(502, 'Нет связи с сервером блога')
    }
  }

  return async (req: Request) => {
    const url = new URL(req.url)
    const path = url.pathname
    const auth = req.headers.get('authorization') ?? ''
    const bearer = (credential?: string) => !!credential && equal(auth, `Bearer ${credential}`)
    const method = req.method
    const source = req.headers.get('origin')
    if (source && source !== publicUrl.origin && !(local && source === origin.replace('localhost', '127.0.0.1'))) {
      return problem(403, 'Недопустимый источник')
    }
    if (path === '/mcp') {
      const restricted = bearer(config.producerToken)
      if (!restricted && !bearer(token)) {
        return new Response(null, { status: 401, headers: { 'WWW-Authenticate': 'Bearer' } })
      }
      const limit = rateLimit(restricted ? 'producer' : 'mcp')
      if (limit) return limit
      if (method === 'POST') {
        const rpc = await req.clone().json().catch(() => null)
        if (!rpc || Array.isArray(rpc)) return problem(400, 'Ожидается один запрос MCP')
        if (rpc.method === 'tools/call' && (typeof rpc.params?.name !== 'string' ||
          (restricted ? !canProduce(rpc.params.name) : isInboxOperation(rpc.params.name)))) {
          const data = { code: 'FORBIDDEN', message: 'Недостаточно прав для этого инструмента' }
          return Response.json({ jsonrpc: '2.0', id: rpc.id ?? null, result: {
            isError: true, structuredContent: data, content: [{ type: 'text', text: JSON.stringify(data) }],
          } })
        }
      }
      return proxy(req, path, restricted ? 'producer' : 'owner')
    }
    if (local && !['localhost', '127.0.0.1'].includes(new URL(req.url).hostname)) return problem(403, 'Только локальный доступ')
    const direct = path.startsWith('/api/v2/') && !!auth
    if (direct && !bearer(config.apiToken)) return problem(401, 'Требуется API-токен')
    const key = req.headers.get('cookie')?.match(/(?:^|;\s*)pero=([^;]+)/)?.[1] ?? ''
    const now = Date.now()
    const authenticated = !password || (sessions.get(key) ?? 0) > now
    if (!direct && path !== '/api/session' && !authenticated) return problem(401, 'Войдите в блог')
    if (!direct && method !== 'GET' && (!source || req.headers.get('x-pero') !== '1')) return problem(403, 'Недопустимый запрос')
    if (path === '/api/session') {
      if (method === 'GET') return Response.json({ authenticated, protected: !!password,
        ...(authenticated && { access: { producer: !!config.producerToken, rest: !!config.apiToken, scopes: producerScopes } }),
      })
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
    if (method === 'GET' && path.startsWith('/api/docs')) {
      const asset = new Map([
        ['/api/docs', 'swagger.html'], ['/api/docs/ui.js', 'ui.js'], ['/api/docs/swagger-ui.css', 'swagger-ui.css'],
        ['/api/docs/swagger-ui-bundle.js', 'swagger-ui-bundle.js'],
      ]).get(path)
      if (!asset) return problem(404, 'Не найдено')
      return new Response(Bun.file(new URL(`../dist/${asset}`, import.meta.url)), { headers: {
        'Content-Security-Policy': "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'",
        'X-Content-Type-Options': 'nosniff',
      } })
    }
    if (path.startsWith('/api/v2/')) {
      const limit = direct && rateLimit('rest')
      if (limit) return limit
      if (path === '/api/v2/openapi.json' && method === 'GET' && !url.search) return proxy(req, path, direct ? 'producer' : 'owner')
      const sessionRoute = ownerRoute(method, path)
      if (sessionRoute) {
        if (direct) return problem(403, 'Нужна сессия владельца')
        if (sessionRoute.kind === 'inbox' || sessionRoute.kind === 'review') {
          for (const key of url.searchParams.keys()) if (!sessionRoute.query.includes(key)) return problem(400, 'Неизвестный параметр запроса')
        } else if (url.search && !(sessionRoute.kind === 'file' && url.search === '?download=true')) return problem(400, 'Неизвестный параметр запроса')
        return proxy(req, path + url.search)
      }
      const match = matchRoute(method, path)
      if (!match) return problem(404, 'Неизвестный маршрут или метод')
      if (direct && !canProduce(match.name)) return problem(403, 'Недостаточно прав')
      for (const key of url.searchParams.keys()) if (!match.query.includes(key)) return problem(400, 'Неизвестный параметр запроса')
      return proxy(req, path + url.search, direct ? 'producer' : 'owner')
    }
    if ((path === '/api/items' && ['GET', 'POST'].includes(method)) ||
      (/^\/api\/items\/[a-f0-9-]{36}$/.test(path) && ['PUT', 'DELETE'].includes(method))) return proxy(req, path)
    return problem(404, 'Не найдено')
  }
}
