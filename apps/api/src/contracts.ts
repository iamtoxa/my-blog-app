import { canProduce, inboxRoutes, inboxScopes, isInboxOperation, reviewRoutes, routes, type InboxRoute, type Operation, type ReviewRoute } from '@blog/shared'
import { z } from 'zod'
import { ownerInputs } from './inbox-owner'
import { reviewInputs } from './review'
import { tools } from './mcp'

export const producerContracts = tools.filter(tool => isInboxOperation(tool.name)).map(tool => ({
  ...tool, producer: true, scope: inboxScopes[tool.name as keyof typeof inboxScopes], rest: null,
}))
export const contracts = tools.filter(tool => Object.hasOwn(routes, tool.name)).map(tool => {
  const { method, path, scope } = routes[tool.name as Operation]
  return { ...tool, scope, producer: canProduce(tool.name), rest: { method, path } }
})

export function openapi(restricted = false) {
  const paths: Record<string, Record<string, object>> = {}
  const owner = (Object.keys(inboxRoutes) as InboxRoute[]).map(name => {
    const rest = inboxRoutes[name]
    const input = rest.path.includes(':id') ? ownerInputs[name].extend({ id: z.uuid() }) : ownerInputs[name]
    return { rest, name: `owner_inbox_${name}`, producer: false, scope: 'assistant:owner',
      description: `Диалог владельца · ${name}`, inputSchema: z.toJSONSchema(input, { io: 'input', target: 'draft-7' }) as typeof tools[number]['inputSchema'] }
  })
  const reviews = (Object.keys(reviewRoutes) as ReviewRoute[]).map(name => {
    const rest = reviewRoutes[name]
    const input = name === 'queue' ? reviewInputs.queue : name === 'apply' ? reviewInputs.apply.extend({ id: z.uuid() })
      : reviewInputs.undo.extend({ id: z.uuid(), reviewId: z.uuid() })
    return { rest, name: `owner_review_${name}`, producer: false, scope: 'items:owner', description: rest.description,
      inputSchema: z.toJSONSchema(input, { io: 'input', target: 'draft-7' }) as typeof tools[number]['inputSchema'] }
  })
  for (const tool of [...contracts, ...owner, ...reviews]) {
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
        ...(tool.name === 'owner_inbox_send' && { 201: { description: 'Сообщение сохранено в очереди' } }),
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
