import { expect, spyOn, test } from 'bun:test'
import type { AssistantEvent, AssistantStatus } from '@blog/shared'
import { client } from './api'
import { changeRead, emptyFilters, facts, feedOptions, groupEvents, pdfPath, refreshAssistant } from './AssistantFeed'

function event(id: string, occurredAt: string, status: AssistantStatus, operationId: string | null = 'sync'): AssistantEvent {
  return { id, occurredAt, status, operationId, createdAt: '2027-01-03T08:00:00Z', title: 'Отчёт', body: 'Текст',
    severity: 'info', actorKind: 'producer', category: 'sync', pushPolicy: 'default', related: [], readAt: null, summary: {} }
}

test('group across pages by actual blog time, not insertion time or browser day', () => {
  const start = event('1', '2026-12-31T20:59:00Z', 'started')
  const result = event('2', '2026-12-31T21:02:00Z', 'partial')
  const pending = event('3', '2026-12-31T21:03:00Z', 'progress', 'other')
  const groups = groupEvents([{ events: [result, pending] }, { events: [result, start] }], 'Europe/Moscow', new Date('2027-01-01T04:30:00Z'))
  expect(groups.map(g => [g.key, g.label])).toEqual([['2027-01-01', 'Сегодня'], ['2026-12-31', 'Вчера']])
  expect(groups.flatMap(g => g.rows.map(r => [r.time, r.event.status, r.unconfirmed]))).toEqual([
    ['00:03', 'progress', true], ['00:02', 'partial', false], ['23:59', 'started', false],
  ])
})

test('no inferred success or invented metrics for an old start', () => {
  const pending = event('1', '2025-01-01T00:00:00Z', 'started', null)
  const [day] = groupEvents([{ events: [pending] }], 'Asia/Kathmandu', new Date('2026-02-01'))
  expect(day.rows).toEqual([{ event: pending, time: '05:45', unconfirmed: true }])
  expect(facts({})).toEqual([])
  expect(facts({ snapshotsCreated: 0, warningsCount: 2 })).toEqual([
    { name: 'Сохранено замеров', value: 0 }, { name: 'Предупреждений', value: 2 },
  ])
})

test('feed query keys isolate the header and keep cursor out of filter identity', () => {
  const options = feedOptions({ category: 'sync', status: 'failed', unread: true, search: '  итоги  ' })
  expect(options.queryKey).toEqual(['v2', 'list_assistant_events', 'feed', {
    category: 'sync', status: 'failed', unread: true, search: 'итоги', limit: 25,
  }])
  expect(feedOptions(emptyFilters).queryKey.at(-1)).toEqual({ limit: 25 })
  expect(options.initialPageParam).toBeNull()
  expect(options.getNextPageParam({ events: [], unreadCount: 3, cutoff: 11, nextCursor: 'opaque' })).toBe('opaque')
})

test('owner writes use explicit read state and the list cutoff; refresh includes badge, all filters and details', async () => {
  const fetch = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 204 }))
  const keys = [feedOptions(emptyFilters).queryKey, ['v2', 'list_assistant_events', { limit: 1 }],
    ['v2', 'get_assistant_event', { id: 'one' }], ['v2', 'list_topics', {}]]
  try {
    await changeRead({ id: 'one', read: true })
    await changeRead({ id: 'one', read: false })
    await changeRead({ cutoff: 42 })
    expect(fetch.mock.calls.map(([url, init]) => [url, init?.method, init?.body])).toEqual([
      ['/api/v2/assistant/events/one/read', 'POST', '{}'], ['/api/v2/assistant/events/one/unread', 'POST', '{}'],
      ['/api/v2/assistant/events/read-all', 'POST', '{"cutoff":42}'],
    ])
    keys.forEach(key => client.setQueryData(key, {}))
    await refreshAssistant()
    expect(keys.map(key => client.getQueryState(key)?.isInvalidated)).toEqual([true, true, true, false])
  } finally {
    fetch.mockRestore()
    keys.forEach(queryKey => client.removeQueries({ queryKey, exact: true }))
  }
})

test('PDF actions point only to private same-origin routes', () => {
  expect(pdfPath('abc')).toBe('/api/v2/assistant/artifacts/abc/file')
  expect(pdfPath('abc', true)).toBe('/api/v2/assistant/artifacts/abc/file?download=true')
  expect(pdfPath('https://outside/a?b')).toBe('/api/v2/assistant/artifacts/https%3A%2F%2Foutside%2Fa%3Fb/file')
})
