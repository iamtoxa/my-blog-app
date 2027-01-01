import type { AssistantCategory, AssistantEvent, AssistantPage, AssistantStatus } from '@blog/shared'
import { client, request } from './api'
import { localDay, shiftDay, toDate } from './model'
import { refreshInbox } from './InboxApi'
import { v2 } from './v2'

export type { AssistantPage } from '@blog/shared'
export type Filters = { category: AssistantCategory | ''; status: AssistantStatus | ''; unread: boolean; search: string }
export const emptyFilters: Filters = { category: '', status: '', unread: false, search: '' }
const list = 'list_assistant_events'
export const detail = 'get_assistant_event'

export function feedOptions({ category, status, unread, search }: Filters) {
  const filters = { limit: 25, ...(category && { category }), ...(status && { status }),
    ...(unread && { unread }), ...(search.trim() && { search: search.trim() }) }
  return {
    queryKey: ['v2', list, 'feed', filters],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }: { pageParam: string | null }) => v2<AssistantPage>(list, { ...filters, ...(pageParam && { cursor: pageParam }) }),
    getNextPageParam: (page: AssistantPage) => page.nextCursor,
  }
}

export type ReadChange = { id: string; read: boolean } | { cutoff: number }
export function changeRead(change: ReadChange) {
  const base = 'v2/assistant/events/'
  if ('cutoff' in change) return request<void>(base + 'read-all', 'POST', { cutoff: change.cutoff })
  return request<void>(`${base}${encodeURIComponent(change.id)}/${change.read ? 'read' : 'unread'}`, 'POST', {})
}
export async function refreshEvents() {
  await Promise.all([list, detail].map(name => client.invalidateQueries({ queryKey: ['v2', name] })))
}
export async function refreshAssistant() {
  await Promise.all([refreshEvents(), refreshInbox()])
}

export const statusNames = {
  started: 'Начато', progress: 'В работе', completed: 'Завершено', partial: 'Частично', failed: 'Ошибка',
  needs_action: 'Нужно решение', info: 'Информация', cancelled: 'Отменено',
} satisfies Record<AssistantStatus, string>
const summaryNames = {
  publishedFound: 'Найдено публикаций', publishedCreated: 'Добавлено', publishedUpdated: 'Обновлено',
  snapshotsCreated: 'Сохранено замеров', checkpointsMeasured: 'Контрольных точек', creditsUsed: 'Потрачено кредитов',
  creditsUsedToday: 'Кредитов за сегодня', dailyCreditLimit: 'Дневной лимит', warningsCount: 'Предупреждений',
} satisfies Record<keyof AssistantEvent['summary'], string>
export function facts(summary: AssistantEvent['summary']) {
  return (Object.keys(summaryNames) as (keyof typeof summaryNames)[]).flatMap(key => {
    const value = summary[key]
    return value === undefined ? [] : [{ name: summaryNames[key], value }]
  })
}

export function groupEvents(pages: Pick<AssistantPage, 'events'>[], timezone: string, now = new Date()) {
  const today = localDay(now, timezone)
  const yesterday = shiftDay(today, -1)
  const calendar = new Intl.DateTimeFormat('sv-SE', { timeZone: timezone })
  const clock = new Intl.DateTimeFormat('ru', { timeZone: timezone, hour: '2-digit', minute: '2-digit' })
  const days = new Map<string, { event: AssistantEvent; time: string; unconfirmed: boolean }[]>()
  const seen = new Set<string>()
  const finished = new Set<string>()
  const events = pages.flatMap(page => page.events).sort((a, b) => Date.parse(b.occurredAt) - Date.parse(a.occurredAt))
  for (const event of events) {
    if (seen.has(event.id)) continue
    seen.add(event.id)
    const { status, operationId } = event
    const date = new Date(event.occurredAt)
    const key = calendar.format(date)
    const rows = days.get(key) ?? []
    const unconfirmed = (status === 'started' || status === 'progress') && !(operationId && finished.has(operationId))
    if (operationId && ['completed', 'partial', 'failed', 'cancelled'].includes(status)) finished.add(operationId)
    rows.push({ event, time: clock.format(date), unconfirmed })
    days.set(key, rows)
  }
  return Array.from(days, ([key, rows]) => ({ key, rows, label: key === today ? 'Сегодня' : key === yesterday ? 'Вчера'
    : toDate(key).toLocaleDateString('ru', { day: 'numeric', month: 'long', year: 'numeric' }) }))
}

export function pdfPath(id: string, download = false) {
  return `/api/v2/assistant/artifacts/${encodeURIComponent(id)}/file${download ? '?download=true' : ''}`
}
