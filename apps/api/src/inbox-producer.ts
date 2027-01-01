import { z } from 'zod'
import { iso } from './analytics-common'
import { create, createRequestEvent } from './assistant'
import { fail, once, operation } from './domain'
import { history, listRequests, messageText, present, readRequest, requestListSchema, transition, type RequestRow } from './inbox-common'
import type { Store } from './store'
import { id } from './validation'

const namespace = 'inbox:producer'
const leaseSeconds = 900
const key = z.string().min(1).max(255).regex(/^[^\x00-\x1f\x7f-\x9f]+$/).trim().min(1)
const claim = z.strictObject({ claimKey: key, requestId: id.optional() })
const leased = { id, leaseId: id, expectedRevision: z.int().positive(), idempotencyKey: key }
const progress = z.strictObject({
  ...leased, progressText: messageText(1000).optional(),
  extendLeaseSeconds: z.int().min(1).max(1800).default(leaseSeconds),
})
const resolve = z.strictObject({
  ...leased, status: z.enum(['completed', 'partial', 'failed', 'awaiting_input', 'cancelled']),
  title: create.shape.title, body: messageText(10000), related: create.shape.related, summary: create.shape.summary,
})

function producerOperation<S extends z.ZodObject>(description: string, input: S, run: (store: Store, data: z.output<S>) => object) {
  return operation(description, input, (store, data, actor) => {
    if (actor !== 'producer') fail('FORBIDDEN', 'Только продюсер может обрабатывать запросы')
    return run(store, data)
  })
}

function active(row: RequestRow) {
  return row.status === 'in_progress' && row.claimedBy === 'producer' && row.leaseId !== null &&
    row.leaseExpiresAt !== null && Date.parse(row.leaseExpiresAt) > Date.now()
}
function checkLease(row: RequestRow, input: { leaseId: string; expectedRevision: number }) {
  if (!active(row) || row.leaseId !== input.leaseId || row.revision !== input.expectedRevision) {
    fail('CONFLICT', 'Проверьте состояние, версию и срок аренды запроса', row.revision)
  }
}

type ClaimResult = { action: 'empty' | 'busy' } | { id: string }
function claimNext(store: Store, input: z.output<typeof claim>) {
  const { db } = store
  const { claimKey, requestId } = input
  // Reserve even a miss: a retry of the same wake must never take later work.
  const saved = once(store, namespace, claimKey, ['claim', input], (): ClaimResult => {
    const next = db.query<{ id: string }, []>(`SELECT q.id FROM assistant_requests q WHERE q.status='queued'
      AND NOT EXISTS (SELECT 1 FROM assistant_requests a WHERE a.threadId=q.threadId AND a.status='in_progress')
      ORDER BY q.sequence LIMIT 1`).get()
    if (requestId && requestId !== next?.id) {
      const target = readRequest(db, requestId)
      if (target.status !== 'queued') fail('CONFLICT', 'Запрос не в очереди', target.revision)
      if (next) fail('CONFLICT', 'Сначала возьмите первый доступный запрос', target.revision)
    }
    if (!next) {
      const busy = db.query("SELECT 1 FROM assistant_requests WHERE status='in_progress' LIMIT 1").get()
      return { action: busy ? 'busy' : 'empty' }
    }
    const row = readRequest(db, next.id)
    const now = Date.now()
    transition(db, row, 'in_progress', 'producer', 'claimed', {
      claimedAt: iso(now), claimedBy: 'producer', claimKey, attempts: row.attempts + 1,
      leaseId: crypto.randomUUID(), leaseExpiresAt: iso(now + leaseSeconds * 1000),
    })
    return { id: row.id }
  })
  const result = saved.value as ClaimResult
  if ('action' in result) return result
  const row = readRequest(db, result.id)
  const request = present(db, row)
  if (!active(row) || row.claimKey !== claimKey) return { action: 'unchanged', request }
  return { action: saved.repeated ? 'unchanged' : 'claimed', request, leaseId: row.leaseId, leaseExpiresAt: row.leaseExpiresAt }
}

function updateProgress(store: Store, input: z.output<typeof progress>) {
  const { db } = store
  const { id, progressText, extendLeaseSeconds, idempotencyKey } = input
  const saved = once(store, namespace, idempotencyKey, ['progress', input], () => {
    const row = readRequest(db, id)
    checkLease(row, input)
    if (!row.cancellationRequestedAt) {
      const until = Math.max(Date.parse(row.leaseExpiresAt!), Date.now() + extendLeaseSeconds * 1000)
      transition(db, row, 'in_progress', 'producer', 'progress', {
        progressText: progressText ?? row.progressText, leaseExpiresAt: iso(until),
      })
    }
    return { id }
  })
  const row = readRequest(db, id)
  const leaseExpiresAt = active(row) && row.leaseId === input.leaseId ? row.leaseExpiresAt : null
  return { request: present(db, row), leaseExpiresAt, action: saved.repeated || row.cancellationRequestedAt ? 'unchanged' : 'updated' }
}

function finish(store: Store, input: z.output<typeof resolve>) {
  const { db } = store
  const { id, idempotencyKey, status, title, body, related, summary } = input
  let pushQueuedCount = 0
  // Match the entire original intent before checking the now-released lease on a retry.
  const saved = once(store, namespace, idempotencyKey, ['resolve', input], () => {
    const row = readRequest(db, id)
    checkLease(row, input)
    if (status === 'cancelled' && !row.cancellationRequestedAt) fail('CONFLICT', 'Автор не запрашивал отмену', row.revision)
    if (row.cancellationRequestedAt && (status === 'failed' || status === 'awaiting_input')) {
      fail('CONFLICT', 'Подтвердите отмену или сообщите фактический результат', row.revision)
    }
    const result = createRequestEvent(store, id, {
      status: status === 'awaiting_input' ? 'needs_action' : status, title, body, related, summary,
    })
    transition(db, row, status, 'producer', 'resolved', { finishedAt: result.event.createdAt, responseEventId: result.event.id,
      lastErrorCode: status === 'failed' ? 'PRODUCER_FAILED' : null })
    pushQueuedCount = result.pushQueuedCount
    return { id, eventId: result.event.id }
  })
  const request = present(db, readRequest(db, id))
  if (request.response?.id !== (saved.value as { eventId: string }).eventId) fail('CONFLICT', 'Ответ не соответствует запросу')
  return { request, event: request.response, action: saved.repeated ? 'unchanged' : 'created', pushQueuedCount }
}

export const inboxProducer = {
  list_assistant_requests: producerOperation('Список запросов без текста. Очередь в порядке поступления.',
    requestListSchema, ({ db }, filters) => listRequests(db, filters, true)),
  get_assistant_request: producerOperation('Прочитать взятый запрос или историю без ключа аренды.',
    z.strictObject({ id }), ({ db }, { id }) => {
      const row = readRequest(db, id)
      if (!row.claimedAt) fail('CONFLICT', 'Запрос не был взят в работу', row.revision)
      return { request: present(db, row), history: history(db, row) }
    }),
  claim_assistant_request: producerOperation('Взять первый доступный запрос на 15 минут. Для новой попытки опроса нужен новый claimKey.', claim, claimNext),
  update_assistant_request_progress: producerOperation('Обновить ход работы и продлить аренду. Перед действием проверьте cancellationRequestedAt.', progress, updateProgress),
  resolve_assistant_request: producerOperation('Завершить запрос одним ответом или задать уточняющий вопрос. При повторе сохраните ключ и все поля.', resolve, finish),
}
