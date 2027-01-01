import type { InboxHealth, InboxRoute } from '@blog/shared'
import { z } from 'zod'
import { iso } from './analytics-common'
import { checkLink, ownerLink } from './assistant'
import { fail, once } from './domain'
import { activeCount, expireRequests, listRequests, messageText, present, readRequest, record, requestListSchema, transition } from './inbox-common'
import { enqueueSignal, resignal, signalHealth, wakeSignals } from './signal'
import type { Store } from './store'
import { id } from './validation'

const send = z.strictObject({
  clientRequestId: id, body: messageText(10000),
  replyToRequestId: id.optional(), retryOfRequestId: id.optional(),
  related: z.array(ownerLink).max(10).default([]),
}).refine(data => !(data.replyToRequestId && data.retryOfRequestId))
const empty = z.strictObject({})
export const ownerInputs = {
  send, list: requestListSchema, detail: empty, cancel: z.strictObject({ expectedRevision: z.int().positive() }), resignal: empty, health: empty,
} satisfies Record<InboxRoute, z.ZodObject>

function limit(key: string, fallback: number) {
  const value = Number(process.env[key])
  return Number.isSafeInteger(value) && value > 0 ? value : fallback
}
function submit(store: Store, raw: unknown) {
  const input = send.parse(raw)
  const { db } = store
  const { clientRequestId, body, related, replyToRequestId, retryOfRequestId } = input
  const saved = once(store, 'inbox:owner', clientRequestId, input, () => {
    const recent = db.query<{ n: number }, [string]>('SELECT count(*) n FROM assistant_requests WHERE createdAt>?').get(iso(Date.now() - 60000))!.n
    if (recent >= limit('ASSISTANT_REQUESTS_PER_MINUTE', 20) || activeCount(db) >= limit('ASSISTANT_REQUESTS_MAX_ACTIVE', 100)) {
      fail('RATE_LIMITED', 'Лимит сообщений исчерпан. Повторите отправку позже.')
    }
    const parent = replyToRequestId ?? retryOfRequestId
    const previous = parent && readRequest(db, parent)
    if (retryOfRequestId && (!previous || !['failed','needs_review'].includes(previous.status))) {
      fail('CONFLICT', 'Повтор разрешён только после ошибки или проверки результата')
    }
    for (const target of related) checkLink(db, target, 'owner')
    const first = db.query<{ threadId: string }, []>('SELECT threadId FROM assistant_requests ORDER BY sequence LIMIT 1').get()
    const thread = first?.threadId ?? crypto.randomUUID()
    if (previous && previous.threadId !== thread) fail('NOT_FOUND', 'Сообщение не найдено')
    const now = iso(Date.now())
    const requestId = crypto.randomUUID()
    db.query(`INSERT INTO assistant_requests(id,clientRequestId,body,actorKind,threadId,replyToRequestId,retryOfRequestId,
      related,status,createdAt,updatedAt,sequence,revision,attempts) SELECT ?,?,?,'owner',?,?,?,?,'queued',?,?,coalesce(max(sequence),0)+1,1,0 FROM assistant_requests`)
      .run(requestId, clientRequestId, body, thread, replyToRequestId ?? null, retryOfRequestId ?? null, JSON.stringify(related), now, now)
    record(db, readRequest(db, requestId), null, 'owner', 'submitted')
    enqueueSignal(db, requestId)
    return { id: requestId }
  })
  const request = present(db, readRequest(db, (saved.value as { id: string }).id))
  return { request, action: saved.repeated ? 'unchanged' : 'created', signalState: request.signalState }
}
function health({ db }: Store): InboxHealth {
  const data = db.query<Pick<InboxHealth, 'lastClaimedAt' | 'queuedCount' | 'oldestQueuedAt' | 'lastResponseAt' | 'needsReviewCount'>, []>(`SELECT
    max(claimedAt) AS lastClaimedAt, count(*) FILTER(WHERE status='queued') AS queuedCount,
    min(createdAt) FILTER(WHERE status='queued') AS oldestQueuedAt,
    max(finishedAt) FILTER(WHERE status='completed') AS lastResponseAt,
    count(*) FILTER(WHERE status='needs_review') AS needsReviewCount FROM assistant_requests`).get()!
  return { queueEnabled: true, ...signalHealth(db), ...data }
}
function handle(store: Store, name: InboxRoute, pathId: string | undefined, input: unknown) {
  const { db } = store
  if (name === 'send') return submit(store, input)
  if (name === 'list') return listRequests(db, requestListSchema.parse(input), false)
  if (name !== 'cancel') empty.parse(input)
  if (name === 'health') return health(store)
  let row = readRequest(db, id.parse(pathId))
  if (name === 'detail') return { request: present(db, row) }
  if (name === 'resignal') {
    if (row.status !== 'queued') fail('CONFLICT', 'Запрос уже не в очереди', row.revision)
    resignal(db, row.id)
  } else {
    const { expectedRevision } = ownerInputs.cancel.parse(input)
    if (expectedRevision !== row.revision) fail('CONFLICT', 'Обновите диалог', row.revision)
    const now = iso(Date.now())
    if (row.status === 'queued') row = transition(db, row, 'cancelled', 'owner', 'withdrawn', { finishedAt: now })
    else if (row.status !== 'in_progress') fail('CONFLICT', 'Запрос уже закрыт', row.revision)
    else if (!row.cancellationRequestedAt) row = transition(db, row, 'in_progress', 'owner', 'cancel_requested', { cancellationRequestedAt: now })
  }
  const request = present(db, row)
  return { request, action: 'updated', signalState: request.signalState }
}
export function ownerInbox(store: Store, name: InboxRoute, pathId: string | undefined, input: unknown) {
  expireRequests(store.db)
  const run = store.db.transaction(() => handle(store, name, pathId, input))
  const result = ['list','detail','health'].includes(name) ? run.deferred() : run.immediate()
  const created = 'action' in result && result.action === 'created'
  if (created || name === 'resignal') wakeSignals(store.db)
  return Response.json(result, { status: created ? 201 : 200, headers: { 'cache-control': 'no-store' } })
}
