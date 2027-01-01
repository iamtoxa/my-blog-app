import { matchRoute, type Actor } from '@blog/shared'
import { DomainError, fail, safeError } from './domain'
import { execute } from './registry'
import type { Store } from './store'

export function restError(error: DomainError) {
  return Response.json(error.body(), { status: error.status, headers: { 'cache-control': 'no-store' } })
}
function parseQuery(params: URLSearchParams, allowed: string[]) {
  const data: Record<string, unknown> = {}
  for (const key of new Set(params.keys())) {
    if (!allowed.includes(key)) fail('INVALID_ARGUMENT', 'Неизвестный параметр запроса')
    const values = params.getAll(key)
    if (['ids', 'excludeDecisions'].includes(key)) { data[key] = values; continue }
    if (values.length !== 1) fail('INVALID_ARGUMENT', 'Повтор параметра запроса')
    const value = values[0]
    if (['limit', 'horizonHours'].includes(key) && /^\d+(\.\d+)?$/.test(value)) data[key] = Number(value)
    else if (['includeArchived', 'archived', 'includeOverdue'].includes(key) && ['true', 'false'].includes(value)) data[key] = value === 'true'
    else data[key] = value
  }
  return data
}
export async function rest(request: Request, store: Store, actor: Actor) {
  try {
    const { pathname, searchParams } = new URL(request.url)
    const match = matchRoute(request.method, pathname)
    if (!match) fail('NOT_FOUND', 'Маршрут не найден')
    const query = parseQuery(searchParams, match.query)
    const data = request.method === 'GET' ? query : await request.json()
    if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(match.params).some(k => Object.hasOwn(data, k))) {
      fail('INVALID_ARGUMENT', 'Нужен JSON-объект без дублирования параметров пути')
    }
    const result = execute(store, match.name, { ...data, ...match.params }, actor)
    return Response.json(result, { headers: { 'cache-control': 'no-store' } })
  } catch (error) { return restError(safeError(error)) }
}
