import { afterEach, beforeEach, expect, test } from 'bun:test'
import { canProduce, inboxScopes, legacyScopes, routes, type CardSummary, type ItemComment } from '@blog/shared'
import { CallToolResultSchema, ListToolsResultSchema } from '@modelcontextprotocol/sdk/types.js'
import { createBff } from '../../web/server/bff'
import { createApp } from '../src/app'
import { openStore, type Store } from '../src/store'

const origin = 'https://blog.example'
const secret = crypto.randomUUID()
const config = { origin, secret, password: 'test-password', token: 'full', producerToken: 'producer', apiToken: 'direct', local: false }
const headers = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
const browser = { origin, 'x-pero': '1' }
const bearer = (token: string) => ({ authorization: `Bearer ${token}` })
const items = '/api/v2/items'
const queue = `${items}/review?mode=new&limit=10`
const deferred = `${items}/review?mode=deferred&limit=10`
const review = (id: string) => `${items}/${id}/review`
const undo = (id: string, reviewId: string) => `${review(id)}/${reviewId}/undo`
const decision = (expectedRevision: number, action = 'work') => ({ action, expectedRevision, idempotencyKey: `review:${crypto.randomUUID()}` })
const cancel = (expectedRevision: number) => ({ expectedRevision, idempotencyKey: `undo:${crypto.randomUUID()}` })

let store: Store
let app: ReturnType<typeof createApp>
let bff: ReturnType<typeof createBff>
let close: () => void
beforeEach(() => {
  store = openStore(':memory:')
  app = createApp(store, secret)
  // Proxy over loopback without app.listen(), which would start background workers.
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: req => app.handle(req) })
  close = () => server.stop(true)
  bff = createBff({ ...config, api: server.url.origin })
})
afterEach(() => {
  close()
  store.close()
})

function idea(decision: CardSummary['decision'] = null) {
  return store.insert({ title: 'Монтаж', channel: 'instagram', script: 'Сцена 1', decision }, 'producer')
}
function request(path: string, data?: object, extra: Record<string, string> = {}, method = data ? 'POST' : 'GET') {
  return new Request(origin + path, { method, headers: { ...headers, ...extra }, body: JSON.stringify(data) })
}
async function login() {
  const res = await bff(request('/api/session', { password: config.password }, browser))
  expect(res.status).toBe(200)
  const cookie = res.headers.get('set-cookie')!
  expect(cookie).toContain('HttpOnly')
  return { ...browser, cookie: cookie.split(';')[0] }
}
function client(session: Awaited<ReturnType<typeof login>>) {
  return async (path: string, data?: object, status = 200, method?: string) => {
    const res = await bff(request(path, data, session, method))
    expect(res.status).toBe(status)
    const result = await res.json()
    if (status === 200) expect(res.headers.get('cache-control')).toBe('no-store')
    if (status === 400) expect(result.code).toBe('INVALID_ARGUMENT')
    if (status === 404) expect(result.code).toBe('NOT_FOUND')
    if (status === 409) expect(result.code).toBe('CONFLICT')
    return result
  }
}
async function rpc(token: string, method: string, params: object) {
  const res = await bff(request('/mcp', { jsonrpc: '2.0', id: 1, method, params }, bearer(token)))
  expect(res.status).toBe(200)
  return (await res.json()).result
}
async function call(name: string, args: object, token = config.producerToken) {
  const result = CallToolResultSchema.parse(await rpc(token, 'tools/call', { name, arguments: args }))
  expect(result.content[0]).toEqual({ type: 'text', text: JSON.stringify(result.structuredContent) })
  return result
}
async function producer(name: string, args: object) {
  const result = await call(name, args)
  expect(result.isError).not.toBe(true)
  return result.structuredContent!
}

test('review queue, apply and undo require an owner session; writes require Origin and X-Pero', async () => {
  const session = await login()
  const owner = client(session)
  const item = idea()
  const applied = await owner(review(item.id), decision(item.revision))
  const other = idea()
  const targets: [string, object?][] = [
    [queue], [deferred], [review(other.id), decision(other.revision)],
    [undo(item.id, applied.reviewId), cancel(applied.item.revision)],
  ]
  for (const [path, data] of targets) {
    const forged = { 'x-pero-actor': 'owner' }
    expect((await app.handle(request(path, data, forged))).status).toBe(401)
    for (const actor of [undefined, 'producer', 'admin']) {
      const service = { ...bearer(secret), ...(actor && { 'x-pero-actor': actor }) }
      expect((await app.handle(request(path, data, service))).status).toBe(403)
    }
    expect((await bff(request(path, data, { ...browser, ...forged }))).status).toBe(401)
    for (const token of [config.producerToken, config.token]) {
      expect((await bff(request(path, data, { ...forged, ...bearer(token) }))).status).toBe(401)
    }
    for (const extra of [browser, session]) {
      expect((await bff(request(path, data, { ...extra, ...forged, ...bearer(config.apiToken) }))).status).toBe(403)
    }
    if (data) {
      const { cookie } = session
      const invalid: Record<string, string>[] = [{ cookie, origin }, { cookie, 'x-pero': '1' }, { ...session, origin: 'https://other.invalid' }]
      for (const csrf of invalid) {
        expect((await bff(request(path, data, csrf))).status).toBe(403)
      }
    }
  }
  expect((await owner(queue)).items).toMatchObject([{ id: other.id }])
  expect((await owner(`${items}/${item.id}`)).item).toEqual(applied.item)
})

test('producer and full MCP keep their catalogs and cannot invoke owner review operations', async () => {
  const full = [...Object.keys(legacyScopes), ...Object.keys(routes)]
  const restricted = [...full.filter(canProduce), ...Object.keys(inboxScopes)]
  for (const token of [config.producerToken, config.token]) {
    const tools = ListToolsResultSchema.parse(await rpc(token, 'tools/list', {})).tools
    const names = tools.map(tool => tool.name).sort()
    const limited = token === config.producerToken
    expect(names).toHaveLength(limited ? 46 : 48)
    expect(names).toEqual((limited ? restricted : full).sort())
    expect(names.filter(name => name.includes('review'))).toEqual([])
    for (const name of ['list_review_items', 'review_item', 'undo_item_review']) {
      const result = await call(name, {}, token)
      expect(result.isError).toBe(true)
      expect(limited ? ['FORBIDDEN'] : ['NOT_FOUND', 'FORBIDDEN']).toContain(String(result.structuredContent?.code))
    }
  }
})

test('queue cursor pages expose summaries and full counts, including the separate deferred queue', async () => {
  const owner = client(await login())
  const fresh = Array.from({ length: 11 }, (_, i) => idea(i === 0 ? 'develop' : i === 1 ? 'new' : null))
  const later = [idea('deferred'), idea('deferred')]
  const first = await owner(queue)
  expect(first).toMatchObject({ remainingCount: 11, deferredCount: 2, nextCursor: expect.any(String) })
  expect(first.items).toHaveLength(10)
  const cursor = encodeURIComponent(first.nextCursor)
  await owner(`${deferred}&cursor=${cursor}`, undefined, 400)
  const second = await owner(`${queue}&cursor=${cursor}`)
  expect(second).toMatchObject({ remainingCount: 11, deferredCount: 2, nextCursor: null })
  const ids = (cards: CardSummary[]) => cards.map(card => card.id).sort()
  const cards = [...first.items, ...second.items]
  expect(ids(cards)).toEqual(ids(fresh))
  for (const card of cards) {
    expect(card.revision).toBe(1)
    expect(card.script).toBeUndefined()
  }
  const page = await owner(deferred)
  expect(page).toMatchObject({ remainingCount: 2, deferredCount: 2, nextCursor: null })
  expect(ids(page.items)).toEqual(ids(later))
  const [next] = page.items
  expect(await owner(review(next.id), decision(next.revision, 'reject'))).toMatchObject({
    action: 'applied', item: { id: next.id, decision: 'rejected' }, commentId: null,
  })
  expect(await owner(queue)).toMatchObject({ remainingCount: 11, deferredCount: 1 })
})

test('review rejects unknown fields, forged identities, missing keys and invalid revisions before writing', async () => {
  const owner = client(await login())
  const { id, revision } = idea()
  for (const query of ['mode=all', 'mode=new&limit=0', 'mode=new&mode=deferred', 'mode=new&unknown=1', 'mode=new&cursor=bad']) {
    await owner(`${items}/review?${query}`, undefined, 400)
  }
  async function invalid(path: string, input: object) {
    for (const fields of [{ owner: true }, { source: 'owner' }, { authorKind: 'owner' }, { changes: { decision: 'approved' } },
      { id }, { unknown: true }, { idempotencyKey: undefined }, { expectedRevision: undefined }, { expectedRevision: 0 }, { expectedRevision: '1' }]) {
      await owner(path, { ...input, ...fields }, 400)
    }
    await owner(`${path}?source=owner`, input, 400)
  }
  const input = decision(revision, 'approve')
  await invalid(review(id), input)
  for (const fields of [{ action: 'approved' }, { rating: -1 }, { rating: 11 }, { comment: 123 }]) {
    await owner(review(id), { ...input, ...fields }, 400)
  }
  await owner(review(crypto.randomUUID()), decision(1), 404)
  const applied = await owner(review(id), input)
  expect(applied).toMatchObject({ action: 'applied', reviewId: expect.any(String), item: { id, decision: 'approved', productionStage: null }, commentId: null })
  const path = undo(id, applied.reviewId)
  const revert = cancel(applied.item.revision)
  await invalid(path, revert)
  await owner(undo(id, crypto.randomUUID()), cancel(applied.item.revision), 404)
  await owner(path, { ...revert, reviewId: applied.reviewId }, 400)
  expect(await owner(path, cancel(revision), 409)).toMatchObject({ currentRevision: applied.item.revision })
  expect(await owner(path, revert)).toMatchObject({ action: 'undone', reviewId: applied.reviewId, item: { id }, commentId: null })
})

test('BFF retries are idempotent; both producer reads retain withdrawn owner feedback and its undo note', async () => {
  const owner = client(await login())
  const item = idea('develop')
  const { id } = item
  const { comment } = await producer('append_item_comment', { itemId: id, body: 'Старый комментарий', kind: 'production' })
  const input = { ...decision(item.revision), rating: 9, comment: 'Нужен короткий хук' }
  const applied = await owner(review(id), input)
  expect(applied).toMatchObject({ action: 'applied', reviewId: expect.any(String), commentId: expect.any(String),
    item: { id, revision: 2, script: item.script, decision: 'approved', productionStage: 'script', authorRating: 9, decisionReason: input.comment } })
  const detail = () => producer('get_item_v2', { id })
  const comments = () => producer('list_item_comments', { itemId: id })
  const before = await detail()
  expect(before.item).toEqual(applied.item)
  expect(before.events).toContainEqual(expect.objectContaining({ field: 'decision', newValue: 'approved', source: 'owner' }))
  const rows = before.comments as ItemComment[]
  expect(rows).toHaveLength(2)
  const existing = rows.find(row => row.kind === 'production')!
  expect(existing).toMatchObject(comment as ItemComment)
  const feedback = rows.find(row => row.id === applied.commentId)!
  expect(feedback).toMatchObject({ itemId: id, body: input.comment, authorKind: 'owner', kind: 'feedback', createdAt: expect.any(String) })
  if ('withdrawnAt' in feedback) expect(feedback.withdrawnAt).toBeNull()
  expect((await comments()).comments).toEqual(rows)
  expect(await owner(review(id), input)).toEqual({ ...applied, action: 'unchanged' })
  await owner(review(id), { ...input, rating: 8 }, 409)
  expect(await detail()).toEqual(before)
  expect(await owner(queue)).toMatchObject({ items: [], remainingCount: 0, deferredCount: 0 })

  const path = undo(id, applied.reviewId)
  const revert = cancel(applied.item.revision)
  const undone = await owner(path, revert)
  expect(undone).toMatchObject({ action: 'undone', reviewId: applied.reviewId, commentId: applied.commentId,
    item: { ...item, revision: 3, updatedAt: expect.any(String) } })
  const after = await detail()
  expect(after.item).toEqual(undone.item)
  expect(after.events).toEqual(expect.arrayContaining(before.events as object[]))
  expect(after.events).toContainEqual(expect.objectContaining({ field: 'decision', oldValue: 'approved', newValue: 'develop', source: 'owner' }))
  const history = after.comments as ItemComment[]
  expect(history).toHaveLength(3)
  expect(history).toContainEqual(existing)
  expect(history).toContainEqual(expect.objectContaining({ ...feedback, withdrawnAt: expect.any(String) }))
  const note = history.find(row => row.kind === 'note')!
  expect(note.body).toContain(feedback.id)
  expect(note.body).toMatch(/отмен[её]н|отозван/i)
  expect((await comments()).comments).toEqual(history)
  expect(await owner(path, revert)).toEqual({ ...undone, action: 'unchanged' })
  await owner(path, cancel(undone.item.revision), 409)
  // The card is eligible again: only the reused key can reject this otherwise valid write.
  await owner(review(id), { ...input, expectedRevision: undone.item.revision, rating: 8 }, 409)
  expect(await detail()).toEqual(after)
  expect(await owner(queue)).toMatchObject({ items: [{ id, revision: 3 }], remainingCount: 1, deferredCount: 0 })
})

test('two owner clients cannot overwrite a newer decision or undo across a later edit, even with its revision', async () => {
  const first = client(await login())
  const second = client(await login())
  const { id } = idea()
  const [a, b] = await Promise.all([first(queue), second(queue)])
  expect(a.items).toEqual(b.items)
  const applied = await first(review(id), { ...decision(a.items[0].revision, 'defer'), comment: 'На потом' })
  expect(applied).toMatchObject({ action: 'applied', item: { id, decision: 'deferred', revision: 2 } })
  const stale = { ...decision(b.items[0].revision, 'reject'), comment: 'Устаревший отзыв' }
  expect(await second(review(id), stale, 409)).toMatchObject({ currentRevision: 2 })
  expect(await second(queue)).toMatchObject({ remainingCount: 0, deferredCount: 1 })
  expect(await second(deferred)).toMatchObject({ items: [{ id, revision: 2 }], remainingCount: 1, deferredCount: 1 })
  const changes = { decision: 'approved', productionStage: 'editing', authorRating: 10, title: 'Новая версия' }
  const edited = await second(`${items}/${id}`, { expectedRevision: 2, changes }, 200, 'PATCH')
  expect(edited.item).toMatchObject({ ...changes, revision: 3 })
  const current = await producer('get_item_v2', { id })
  expect(current.item).toEqual(edited.item)
  expect(current.comments).toMatchObject([{ id: applied.commentId, body: 'На потом' }])
  for (const revision of [applied.item.revision, edited.item.revision]) {
    expect(await first(undo(id, applied.reviewId), cancel(revision), 409)).toMatchObject({ currentRevision: 3 })
  }
  expect(await producer('get_item_v2', { id })).toEqual(current)
})
