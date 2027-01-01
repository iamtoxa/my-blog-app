import { create } from 'zustand'
import type { Channel, Item, Status } from '@blog/shared'

export const channelName = { telegram: 'Telegram', instagram: 'Instagram', youtube: 'YouTube', blog: 'Блог', vk: 'VK' }
export const statusName = { planned: 'Запланировано', draft: 'Черновик', published: 'Опубликовано' }
export const months = ['Январь', 'Февраль', 'Март', 'Апрель', 'Май', 'Июнь', 'Июль', 'Август', 'Сентябрь', 'Октябрь', 'Ноябрь', 'Декабрь']
export const weekdays = ['Пн', 'Вт', 'Ср', 'Чт', 'Пт', 'Сб', 'Вс']
export function dateKey(d: Date) {
  return [String(d.getFullYear()).padStart(4, '0'), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-')
}
export const today = () => dateKey(new Date())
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
export type Editor = { item?: Item; date: string | null }
export type Page = 'calendar' | 'ideas'
type UI = {
  page: Page; selected: string; list: boolean; editor: Editor | null
  channel: Channel | ''; status: Status | ''; search: string
  set: (patch: Partial<Omit<UI, 'set' | 'navigate'>>) => void
  navigate: (page: Page) => void
}
export const clearFilters = { channel: '', status: '', search: '' } as const
export const useUI = create<UI>(set => ({
  page: 'calendar', selected: today(), list: false, editor: null, ...clearFilters,
  set, navigate: page => set({ page, ...clearFilters }),
}))
