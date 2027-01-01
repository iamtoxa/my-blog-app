import { canProduce, isInboxOperation, legacyScopes, routes, type Actor, type Item, type Operation } from '@blog/shared'
import { Server } from '@modelcontextprotocol/sdk/server/index.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { CallToolRequestSchema, ListToolsRequestSchema, type Tool } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { Store } from './store'
import { id, ideaFields, publicationFields } from './validation'
import { fail, operation, safeError } from './domain'
import { execute, executeProducer, operations, producerOperations } from './registry'

const byId = z.strictObject({ id })
const hasChanges = (input: object) => Object.keys(input).length > 1
function found(item: Item | null) {
  if (!item) fail('NOT_FOUND', 'Запись не найдена')
  return { item }
}
function legacyKind(kind: 'idea' | 'publication') {
  return {
    list: operation(`List all ${kind}s, newest first.`, z.strictObject({}), store => ({ items: store.list(kind) })),
    get: operation(`Get one ${kind} by ID.`, byId, (store, { id }) => found(store.get(id, kind))),
    remove: operation(`Delete one ${kind} by ID.`, byId, (store, { id }) => {
      if (!store.remove(id, kind)) fail('NOT_FOUND', 'Запись не найдена')
      return { id, deleted: true }
    }),
  }
}
const ideas = legacyKind('idea')
const publications = legacyKind('publication')
const legacy = {
  list_ideas: ideas.list, get_idea: ideas.get, delete_idea: ideas.remove,
  list_publications: publications.list, get_publication: publications.get, delete_publication: publications.remove,
  create_idea: operation('Create an unscheduled draft idea.', ideaFields.partial({ notes: true }),
    (store, { title, notes = '', channel }, actor) => found(store.create({ title, notes, channel, date: null, time: null, status: 'draft' }, actor))),
  update_idea: operation('Edit an idea by ID. Omitted fields are unchanged.', ideaFields.partial().extend({ id }).refine(hasChanges),
    (store, { id, ...changes }, actor) => found(store.update(id, changes, 'idea', actor))),
  schedule_idea: operation('Move an idea to a local YYYY-MM-DD date, optionally at HH:mm. Keeps the same ID.',
    byId.extend({ date: publicationFields.shape.date, time: publicationFields.shape.time.optional() }),
    (store, { id, date, time = null }, actor) => found(store.update(id, { date, time, status: 'planned' }, 'idea', actor))),
  unschedule_publication: operation('Return an unpublished entry to ideas, clearing date and time.', byId,
    (store, { id }, actor) => found(store.update(id, { date: null, time: null, status: 'draft' }, 'publication', actor))),
  create_publication: operation('Create a publication on a local YYYY-MM-DD date, optionally at HH:mm.',
    publicationFields.partial({ notes: true, time: true, status: true }),
    (store, { title, notes = '', channel, date, time = null, status = 'planned' }, actor) =>
      found(store.create({ title, notes, channel, date, time, status }, actor))),
  update_publication: operation('Edit a publication. Omitted fields are unchanged. Set time to null to clear it.',
    publicationFields.partial().extend({ id }).refine(hasChanges),
    (store, { id, ...changes }, actor) => found(store.update(id, changes, 'publication', actor))),
} satisfies Record<keyof typeof legacyScopes, unknown>

const catalog = { ...legacy, ...operations, ...producerOperations }
export const tools: Tool[] = Object.entries(catalog).map(([name, op]) => {
  const readOnlyHint = name.startsWith('list_') || name.startsWith('get_')
  const inputSchema = z.toJSONSchema(op.input, { io: 'input', target: 'draft-7' }) as Tool['inputSchema']
  return { name, description: op.description, inputSchema, annotations: {
    readOnlyHint, openWorldHint: name === 'create_assistant_event' || name === 'resolve_assistant_request',
    destructiveHint: !readOnlyHint && !/^(create_|append_|upsert_(publication|account)_snapshot|\w+_assistant_)/.test(name),
    idempotentHint: readOnlyHint || name.includes('_assistant_') || ['upsert_published_media', 'upsert_publication_snapshot', 'upsert_account_snapshot',
      'link_experiment_item', 'unlink_experiment_item'].includes(name),
  } }
})

export async function handleMcp(request: Request, store: Store, actor: Actor = 'owner') {
  const server = new Server({ name: 'blog-api', version: '2.0.0' }, { capabilities: { tools: {} } })
  server.setRequestHandler(ListToolsRequestSchema, () => ({ tools: tools.filter(t => actor === 'producer' ? canProduce(t.name) : !isInboxOperation(t.name)) }))
  server.setRequestHandler(CallToolRequestSchema, ({ params }) => {
    const name = params.name
    try {
      if (actor !== 'owner' && !canProduce(name)) fail('FORBIDDEN', 'Недостаточно прав для этого инструмента')
      if (!Object.hasOwn(catalog, name)) fail('NOT_FOUND', 'Инструмент не найден')
      const input = params.arguments ?? {}
      const data = isInboxOperation(name) ? executeProducer(store, name, input, actor)
        : Object.hasOwn(routes, name) ? execute(store, name as Operation, input, actor)
        : legacy[name as keyof typeof legacy].run(store, input, actor)
      return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: { ...data } }
    } catch (error) {
      const data = safeError(error).body()
      return { isError: true, content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data }
    }
  })
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  try {
    await server.connect(transport)
    return await transport.handleRequest(request)
  } finally { await server.close() }
}
