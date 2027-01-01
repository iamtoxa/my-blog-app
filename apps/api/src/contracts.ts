import { canProduce, routes, type Operation } from '@blog/shared'
import { tools } from './mcp'

export const contracts = tools.filter(tool => Object.hasOwn(routes, tool.name)).map(tool => {
  const { method, path, scope } = routes[tool.name as Operation]
  return { ...tool, scope, producer: canProduce(tool.name), rest: { method, path } }
})

export function openapi(restricted = false) {
  const paths: Record<string, Record<string, object>> = {}
  for (const tool of contracts) {
    if (restricted && !tool.producer) continue
    const { method, path } = tool.rest
    const parameters: object[] = []
    const properties: Record<string, unknown> = { ...tool.inputSchema.properties }
    const required = new Set(tool.inputSchema.required ?? [])
    const url = path.replace(/:(\w+)/g, (_, name: string) => {
      parameters.push({ in: 'path', name, required: true, schema: properties[name] })
      delete properties[name]
      required.delete(name)
      return `{${name}}`
    })
    if (method === 'GET') {
      for (const [name, schema] of Object.entries(properties)) parameters.push({ in: 'query', name, schema, required: required.has(name) })
    }
    const schema = { type: 'object', additionalProperties: false, properties, required: [...required] }
    const security = [{ session: [] }, ...(tool.producer ? [{ bearer: [] }] : [])]
    const entry = paths[url] ??= {}
    entry[method.toLowerCase()] = {
      operationId: tool.name, summary: tool.description, parameters, security, tags: [tool.scope.split(':')[0]],
      ...(method !== 'GET' && { requestBody: { required: true, content: { 'application/json': { schema } } } }),
      responses: {
        200: { description: 'Результат операции', content: { 'application/json': { schema: { type: 'object', additionalProperties: true } } } },
        default: { description: 'Ошибка', content: { 'application/json': { schema: { type: 'object', properties: {
          code: { type: 'string' }, message: { type: 'string' }, currentRevision: { type: 'integer' },
        } } } } },
      },
    }
  }
  return { openapi: '3.1.0', info: { title: 'Перо · REST', version: '2.0.0', description: 'Действия изменяют реальные данные. Для сессии владельца записи требуют Origin и X-Pero: 1.' },
    components: { securitySchemes: { bearer: { type: 'http', scheme: 'bearer' }, session: { type: 'apiKey', in: 'cookie', name: 'pero' } } }, paths }
}
