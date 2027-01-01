import { expect, spyOn, test } from 'bun:test'
import type { InboxRequest } from '@blog/shared'
import { client } from './api'
import { refreshAssistant } from './AssistantFeed'
import { active, ageMinutes, applyRequest, changeRequest, detailOptions, healthOptions, historyOptions, inboxKey,
  requestNames, stamp, submitMessage } from './InboxApi'

const createdAt = '2027-01-01T22:00:00Z'
const row: InboxRequest = {
  id: 'one', clientRequestId: 'original', actorKind: 'owner', body: 'Текст', threadId: 'main', replyToRequestId: null,
  retryOfRequestId: null, related: [], status: 'queued', createdAt, updatedAt: createdAt, claimedAt: null, finishedAt: null,
  sequence: 1, revision: 3, attempts: 0, progressText: null, cancellationRequestedAt: null, responseEventId: null,
  lastErrorCode: null, pushQueuedAt: null, signalState: 'pending', signalAcceptedAt: null, signalErrorCode: null, response: null, artifacts: [],
}

test('only queued and running requests poll; timestamps use blog time and elapsed minutes', () => {
  expect(Object.keys(requestNames).filter(key => active(key as InboxRequest['status']))).toEqual(['queued', 'in_progress'])
  expect(stamp(createdAt, 'Europe/Moscow')).toContain('01:00')
  expect(ageMinutes(createdAt, Date.parse(createdAt) + 360000)).toBe(6)
  expect(ageMinutes(createdAt, Date.parse(createdAt) - 1000)).toBe(0)
})

test('owner requests use the session helper, opaque cursors, exact write bodies and no private HTTP cache', async () => {
  const fetch = spyOn(globalThis, 'fetch')
  for (let i = 0; i < 6; i++) fetch.mockResolvedValueOnce(Response.json({ request: row }))
  const input = { clientRequestId: row.clientRequestId, body: row.body, replyToRequestId: 'parent' }
  try {
    await historyOptions('in_progress').queryFn({ pageParam: 'a+b/c=' })
    await detailOptions('one').queryFn()
    await healthOptions.queryFn()
    await submitMessage(input)
    await changeRequest(row, 'resignal')
    await changeRequest(row, 'cancel')
    expect(fetch.mock.calls.map(([url, opts]) => [String(url).replace('/api/v2/assistant/requests', ''), opts?.method, opts?.body])).toEqual([
      ['?limit=25&status=in_progress&cursor=a%2Bb%2Fc%3D', 'GET', undefined], ['/one', 'GET', undefined],
      ['/integration/status', 'GET', undefined], ['', 'POST', JSON.stringify(input)],
      ['/one/resignal', 'POST', '{}'], ['/one/cancel', 'POST', '{"expectedRevision":3}'],
    ])
    for (const [, opts] of fetch.mock.calls) {
      expect(opts?.cache).toBe('no-store')
      expect(new Headers(opts?.headers).get('X-Pero')).toBe('1')
    }
  } finally { fetch.mockRestore() }
})

test('confirmed write appears once, cannot regress a revision, and push invalidates history, details, health and badge', async () => {
  const history = historyOptions('').queryKey
  const detail = detailOptions(row.id).queryKey
  const badge = ['v2', 'list_assistant_events', 'badge']
  const keys = [history, historyOptions('queued').queryKey, detail, healthOptions.queryKey, badge]
  const result = { request: row, action: 'created', signalState: 'pending' }
  try {
    keys.forEach(key => client.setQueryData(key, {}))
    client.setQueryData(history, { pages: [{ requests: [], activeCount: 0, nextCursor: 'older' }], pageParams: [null] })
    await applyRequest(result)
    await applyRequest({ ...result, action: 'unchanged' })
    await applyRequest({ ...result, request: { ...row, revision: 2, status: 'cancelled' } })
    expect(client.getQueryData(history)).toEqual({ pages: [{ requests: [row], activeCount: 1, nextCursor: 'older' }], pageParams: [null] })
    expect(client.getQueryData(detail)).toEqual(row)
    await refreshAssistant()
    expect(keys.every(key => client.getQueryState(key)?.isInvalidated)).toBe(true)
  } finally {
    client.removeQueries({ queryKey: inboxKey })
    client.removeQueries({ queryKey: badge })
  }
})
