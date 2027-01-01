import type { InfiniteData } from '@tanstack/react-query'
import type { InboxHealth, InboxPage, InboxRequest, RequestStatus } from '@blog/shared'
import { client, request } from './api'

const path = 'v2/assistant/requests'
export const inboxKey = ['v2', 'assistant-requests']
export const requestNames = {
  queued: 'В очереди', in_progress: 'В работе', awaiting_input: 'Нужно уточнение', completed: 'Готово',
  partial: 'Частично выполнено', failed: 'Ошибка', cancelled: 'Отменено', needs_review: 'Требуется проверка',
} satisfies Record<RequestStatus, string>

export function active(status: RequestStatus) {
  return status === 'queued' || status === 'in_progress'
}

export function historyOptions(status: RequestStatus | '') {
  return {
    queryKey: [...inboxKey, 'history', status],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }: { pageParam: string | null }) => {
      const params = new URLSearchParams({ limit: '25' })
      if (status) params.set('status', status)
      if (pageParam) params.set('cursor', pageParam)
      return request<InboxPage>(`${path}?${params}`)
    },
    getNextPageParam: (page: InboxPage) => page.nextCursor,
  }
}

export function detailOptions(id: string) {
  return {
    queryKey: [...inboxKey, 'request', id],
    queryFn: async () => (await request<{ request: InboxRequest }>(`${path}/${encodeURIComponent(id)}`)).request,
  }
}

export const healthOptions = {
  queryKey: [...inboxKey, 'health'], queryFn: () => request<InboxHealth>(`${path}/integration/status`),
}

export type Submission = Pick<InboxRequest, 'clientRequestId' | 'body'> & {
  replyToRequestId?: string; retryOfRequestId?: string; related?: InboxRequest['related']
}
type Result = { request: InboxRequest; action: string; signalState: string }
export function submitMessage(input: Submission) {
  return request<Result>(path, 'POST', input)
}
export function changeRequest(row: InboxRequest, action: 'cancel' | 'resignal') {
  return request<Result>(`${path}/${encodeURIComponent(row.id)}/${action}`, 'POST',
    action === 'cancel' ? { expectedRevision: row.revision } : {})
}

// Show the confirmed write even if the following history refresh loses connection.
export async function applyRequest({ request: row }: Result) {
  await client.cancelQueries({ queryKey: inboxKey })
  const detail = detailOptions(row.id).queryKey
  if (client.getQueryData(detail)) client.setQueryData<InboxRequest>(detail, old => old && old.revision > row.revision ? old : row)
  const key = historyOptions('').queryKey
  if (!client.getQueryState(key)) return
  client.setQueryData<InfiniteData<InboxPage>>(key, old => {
    if (!old?.pages.length) return {
      pages: [{ requests: [row], nextCursor: null, activeCount: Number(active(row.status)) }], pageParams: [null],
    }
    const previous = old.pages.flatMap(page => page.requests).find(item => item.id === row.id)
    if (previous && previous.revision > row.revision) return old
    const delta = Number(active(row.status)) - (previous && active(previous.status) ? 1 : 0)
    return { ...old, pages: old.pages.map((page, index) => ({ ...page,
      activeCount: Math.max(0, page.activeCount + delta),
      requests: !index && !previous ? [row, ...page.requests] : page.requests.map(item => item.id === row.id ? row : item),
    })) }
  })
}
export function refreshInbox() {
  return client.invalidateQueries({ queryKey: inboxKey })
}

export function ageMinutes(value: string, now = Date.now()) {
  return Math.max(0, Math.floor((now - Date.parse(value)) / 60000))
}
export function stamp(value: string, timezone: string) {
  return new Date(value).toLocaleString('ru', { timeZone: timezone, day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' })
}
