import { create } from 'zustand'
import { stages, type CardSummary, type Channel, type Decision, type Format, type Priority, type Stage, type Status } from '@blog/shared'

export const channelName = { telegram: 'Telegram', instagram: 'Instagram', youtube: 'YouTube', blog: 'Блог', vk: 'VK' }
export const statusName = { planned: 'Запланировано', draft: 'Черновик', published: 'Опубликовано' }
export const months = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь']
export const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
export function dateKey(d: Date) {
  return [String(d.getFullYear()).padStart(4, '0'), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
}
export function localDay(instant: Date, timeZone?: string) {
  return timeZone ? instant.toLocaleDateString('sv-SE', { timeZone }) : dateKey(instant)
}
export function today(): string {
  return localDay(new Date(), useUI.getState().timezone)
}
export const toDate = (key: string) => new Date(`${key}T12:00:00`)
export const dayLabel = (key: string) => toDate(key).toLocaleDateString('ru', { day: 'numeric', month: 'long', weekday: 'long' })
export function monthGrid(selected: string) {
  const first = toDate(selected.slice(0, 7) + '-01')
  const offset = (first.getDay() + 6) % 7
  const last = new Date(first.getFullYear(), first.getMonth() + 1, 0).getDate()
  return Array.from({ length: Math.ceil((offset + last) / 7) * 7 }, (_, index) => {
    const date = new Date(first)
    date.setDate(1 + index - offset)
    return dateKey(date)
  })
}
export function shiftMonth(key: string, delta: number) {
  const date = toDate(key)
  date.setMonth(date.getMonth() + delta, 1)
  return dateKey(date)
}
export function shiftDay(key: string, delta: number) {
  const date = toDate(key)
  date.setDate(date.getDate() + delta)
  return dateKey(date)
}
export function weekGrid(key: string) {
  const offset = (toDate(key).getDay() + 6) % 7
  return weekdays.map((_, i) => shiftDay(key, i - offset))
}
export const shortDate = (key: string) => toDate(key).toLocaleDateString('ru', { day: 'numeric', month: 'short' })
export const boardStages = [null, ...stages] as const
// Only the editor may confirm or correct a publication. Null is a real, reversible stage.
export function stageSteps(stage: Stage | null) {
  const index = boardStages.indexOf(stage)
  const next = boardStages[index + 1]
  return {
    previous: index > 0 && stage !== 'published' ? boardStages[index - 1] : undefined,
    next: next === 'published' ? undefined : next,
  }
}

export type Editor = { item?: CardSummary; date: string | null }
export type Page = 'calendar' | 'ideas' | 'review' | 'production' | 'analytics' | 'experiments' | 'settings' | 'assistant'
export type Section = 'active' | 'deferred' | 'rejected' | 'archive'
export const sortNames = {
  created_desc: 'Сначала новые', updated_desc: 'Недавно изменённые', priority_desc: 'По приоритету',
  rating_desc: 'По оценке', date_asc: 'Ближайшие даты', date_desc: 'Поздние даты',
}
type Filters = {
  channel: Channel | ''; status: Status | ''; search: string; format: Format | ''; topicId: string
  productionStage: Stage | ''; priority: Priority | ''; decision: Decision | ''
}
export const emptyCriteria = {
  channel: '', status: '', search: '', format: '', topicId: '', productionStage: '', priority: '', decision: '',
} as const
export const clearFilters = { ...emptyCriteria, section: 'active', sort: 'created_desc' } as const
export type Criteria = Partial<Filters>
export function criteria(state: Filters): Criteria {
  const { channel, status, search, format, topicId, productionStage, priority, decision } = state
  const fields = { channel, status, search: search.trim(), format, topicId, productionStage, priority, decision }
  return Object.fromEntries(Object.entries(fields).filter(([, value]) => value)) as Criteria
}
export function bankInput(section: Section, filters: Criteria) {
  if (section === 'archive') return { ...filters, kind: 'all', archived: true }
  const idea = { ...filters, kind: 'idea', archived: false }
  return section === 'active' ? { ...idea, excludeDecisions: ['deferred', 'rejected'] } : { ...idea, decision: section }
}

type Period = { scope: 'all' | 'week' | 'undated' | 'range'; dateFrom: string; dateTo: string }
export function productionPeriod({ scope, dateFrom, dateTo }: Period, selected: string) {
  if (scope === 'range') return { kind: 'publication', dateFrom, dateTo }
  if (scope === 'week') {
    const days = weekGrid(selected)
    return { kind: 'publication', dateFrom: days[0], dateTo: days[6] }
  }
  return { kind: scope === 'undated' ? 'idea' : 'all' }
}
type WorkspaceState = Filters & Period & { section: Section; sort: keyof typeof sortNames }
type State = WorkspaceState & {
  page: Page; selected: string; list: boolean; week: boolean; editor: Editor | null; timezone?: string
  saved: Partial<Record<Page, WorkspaceState>>
}
type UI = State & { set: (patch: Partial<State>) => void; navigate: (page: Page) => void }
const defaults: WorkspaceState = { ...clearFilters, scope: 'all', dateFrom: '', dateTo: '' }
export const useUI = create<UI>(update => {
  function set(patch: Partial<State>) {
    update(state => {
      if (!patch.page || patch.page === state.page) return patch
      const { page, selected, list, week, editor, timezone, saved, set, navigate, ...current } = state
      // Editor saves may explicitly reset the destination to reveal a moved card.
      return { saved: { ...saved, [page]: current }, ...(saved[patch.page] ?? defaults), ...patch }
    })
  }
  return { page: 'calendar', selected: dateKey(new Date()), list: false, week: false, editor: null,
    ...defaults, saved: {}, set, navigate: page => set({ page }) }
})
