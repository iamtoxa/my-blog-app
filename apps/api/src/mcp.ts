import type { Item } from '@blog/shared'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js'
import { z } from 'zod'
import type { Store } from './store'
import { id, ideaFields, publicationFields } from './validation'

const byId = z.strictObject({ id })
const hasChanges = (input: object) => Object.keys(input).length > 1
const emptyUpdate = 'Укажите хотя бы одно поле для изменения'

function result(data: Record<string, unknown>): CallToolResult {
  return { content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data }
}

function notFound(): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: 'Запись не найдена' }] }
}

function itemResult(item: Item | null) {
  return item ? result({ item }) : notFound()
}

function createServer(store: Store) {
  const server = new McpServer({ name: 'blog-api', version: '1.0.0' })

  for (const kind of ['idea', 'publication'] as const) {
    server.registerTool(`list_${kind}s`, {
      description: `List all ${kind}s, newest first.`,
      inputSchema: z.strictObject({}),
    }, () => result({ items: store.list(kind) }))

    server.registerTool(`get_${kind}`, {
      description: `Get one ${kind} by ID.`,
      inputSchema: byId,
    }, ({ id }) => itemResult(store.get(id, kind)))

    server.registerTool(`delete_${kind}`, {
      description: `Delete one ${kind} by ID.`,
      inputSchema: byId,
    }, ({ id }) => store.remove(id, kind) ? result({ id, deleted: true }) : notFound())
  }

  server.registerTool('create_idea', {
    description: 'Create an unscheduled draft idea.',
    inputSchema: ideaFields.partial({ notes: true }),
  }, ({ title, notes = '', channel }) => itemResult(store.create({
    title, notes, channel, date: null, time: null, status: 'draft',
  })))

  server.registerTool('update_idea', {
    description: 'Edit an idea by ID. Omitted fields are unchanged.',
    inputSchema: ideaFields.partial().extend({ id }).refine(hasChanges, emptyUpdate),
  }, ({ id, ...changes }) => itemResult(store.update(id, changes, 'idea')))

  server.registerTool('schedule_idea', {
    description: 'Move an idea to the calendar on a local YYYY-MM-DD date, optionally at HH:mm. Keeps the same ID.',
    inputSchema: byId.extend({ date: publicationFields.shape.date, time: publicationFields.shape.time.optional() }),
  }, ({ id, date, time = null }) => itemResult(store.update(id, { date, time, status: 'planned' }, 'idea')))

  server.registerTool('unschedule_publication', {
    description: 'Move a publication back to ideas, clearing date and time and resetting its status to draft.',
    inputSchema: byId,
  }, ({ id }) => itemResult(store.update(id, { date: null, time: null, status: 'draft' }, 'publication')))

  server.registerTool('create_publication', {
    description: 'Create a publication on a local YYYY-MM-DD date, optionally at HH:mm. Status defaults to planned.',
    inputSchema: publicationFields.partial({ notes: true, time: true, status: true }),
  }, ({ title, notes = '', channel, date, time = null, status = 'planned' }) => itemResult(store.create({
    title, notes, channel, date, time, status,
  })))

  server.registerTool('update_publication', {
    description: 'Edit a publication by ID. Omitted fields are unchanged. Set time to null to clear it.',
    inputSchema: publicationFields.partial().extend({ id }).refine(hasChanges, emptyUpdate),
  }, ({ id, ...changes }) => itemResult(store.update(id, changes, 'publication')))

  return server
}

export async function handleMcp(request: Request, store: Store) {
  const server = createServer(store)
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  try {
    await server.connect(transport)
    return await transport.handleRequest(request)
  } finally {
    await server.close()
  }
}
