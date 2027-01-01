import { timingSafeEqual } from 'node:crypto'
import { Elysia } from 'elysia'
import { handleMcp } from './mcp'
import type { Store } from './store'
import { itemInput } from './validation'
import { initialize } from './registry'
import { startPushWorker } from './push-worker'
import { startSignalWorker } from './signal'
import { expireRequests } from './inbox-common'
import { openapi } from './contracts'
import { DomainError } from './domain'
import { rest, restError } from './rest'

function actor(request: Request) {
  return request.headers.get('x-pero-actor') === 'producer' ? 'producer' : 'owner'
}

function error(status: number, error: string, headers?: HeadersInit) {
  return Response.json({ error }, { status, headers })
}

function save(store: Store, body: unknown, id?: string) {
  const invalid = 'Некорректные данные записи'
  const parsed = itemInput.safeParse(body, {
    error: issue => issue.code === 'unrecognized_keys' ? 'Неизвестные поля записи' : invalid,
  })
  if (!parsed.success) return error(400, parsed.error.issues[0]?.message ?? invalid)
  if (id === undefined) return Response.json(store.create(parsed.data), { status: 201 })
  return store.update(id, parsed.data) ?? error(404, 'Запись не найдена')
}

export function createApp(store: Store, secret: string) {
  if (!secret.trim()) throw new Error('Не задан API_SECRET')
  initialize(store)
  const expected = Buffer.from(`Bearer ${secret}`)

  let stopWorker: (() => void) | undefined
  return new Elysia()
    .onStart(() => {
      expireRequests(store.db)
      const stopPush = startPushWorker(store.db)
      const stopSignals = startSignalWorker(store.db)
      const sweep = setInterval(() => {
        try { expireRequests(store.db) } catch { console.warn('Inbox: не удалось проверить сроки аренды') }
      }, 5000)
      stopWorker = () => { clearInterval(sweep); stopSignals(); stopPush() }
    })
    .onRequest(({ request }) => {
      if (request.method === 'GET' && new URL(request.url).pathname === '/health') return
      const auth = Buffer.from(request.headers.get('authorization') ?? '')
      if (auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
        return error(401, 'Требуется авторизация', { 'WWW-Authenticate': 'Bearer' })
      }
      const path = new URL(request.url).pathname
      const role = request.headers.get('x-pero-actor')
      if (role && role !== 'owner' && !(role === 'producer' && (path === '/mcp' || path.startsWith('/api/v2/')))) {
        return error(403, 'Недостаточно прав')
      }
    })
    .onError(({ code, error: cause }) => {
      if (cause instanceof DomainError) return restError(cause)
      if (code === 'PARSE') return error(400, 'Некорректный JSON')
      if (code === 'NOT_FOUND') return error(404, 'Маршрут не найден')
      return error(500, 'Внутренняя ошибка сервера')
    })
    .get('/health', () => ({ ok: true }))
    .get('/api/v2/openapi.json', ({ request }) => openapi(actor(request) === 'producer'))
    .all('/api/v2/*', ({ request }) => rest(request, store, actor(request)), { parse: 'none' })
    .get('/api/items', () => store.list())
    .post('/api/items', ({ body }) => save(store, body), { parse: 'json' })
    .put('/api/items/:id', ({ body, params }) => save(store, body, params.id), { parse: 'json' })
    .delete('/api/items/:id', ({ params }) => store.remove(params.id)
      ? new Response(null, { status: 204 })
      : error(404, 'Запись не найдена'))
    .all('/mcp', ({ request }) => {
      if (request.method !== 'POST') return error(405, 'Допустим только POST', { Allow: 'POST' })
      return handleMcp(request, store, actor(request))
    }, { parse: 'none' })
    .onStop(() => { stopWorker?.(); store.close() })
}
