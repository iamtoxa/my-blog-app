import type { AssistantCategory, AssistantEvent, PushSettings } from '@blog/shared'
import type { Database } from 'bun:sqlite'
import { z } from 'zod'
import { fail } from './domain'

const categories = {
  sync: 'Синхронизация', idea: 'Идея', analysis: 'Аналитика', experiment: 'Эксперимент',
  milestone: 'Достижение', question: 'Вопрос', task: 'Задача', warning: 'Предупреждение',
} satisfies Record<AssistantCategory, string>
const names = Object.keys(categories) as AssistantCategory[]
const time = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable()
const patch = z.strictObject({
  enabled: z.boolean(), categories: z.partialRecord(z.enum(names), z.boolean()),
  started: z.boolean(), progress: z.boolean(), completed: z.boolean(), errors: z.boolean(),
  questions: z.boolean(), detailed: z.boolean(), quietStart: time, quietEnd: time, urgentBypass: z.boolean(),
}).partial()

export const defaults: PushSettings = {
  enabled: true, categories: Object.fromEntries(names.map(name => [name, true])) as PushSettings['categories'],
  started: true, progress: false, completed: true, errors: true, questions: true,
  detailed: false, quietStart: null, quietEnd: null, urgentBypass: false,
}

export function settings(db: Database): PushSettings {
  const row = db.query<{ value: string }, []>('SELECT value FROM push_settings WHERE id=1').get()!
  const saved = JSON.parse(row.value) as PushSettings
  return { ...defaults, ...saved, categories: { ...defaults.categories, ...saved.categories } }
}

export function updateSettings(db: Database, input: unknown): PushSettings {
  const changes = patch.parse(input)
  const previous = settings(db)
  const next = { ...previous, ...changes, categories: { ...previous.categories, ...changes.categories } }
  const { quietStart, quietEnd } = next
  if ((quietStart === null) !== (quietEnd === null) || (quietStart !== null && quietStart === quietEnd)) {
    fail('INVALID_ARGUMENT', 'Укажите начало и конец периода тишины или отключите его')
  }
  db.query('UPDATE push_settings SET value=? WHERE id=1').run(JSON.stringify(next))
  return next
}

export type Notice = Pick<AssistantEvent, 'id' | 'category' | 'status' | 'severity' | 'pushPolicy' | 'operationId'>
export function question(event: Notice) {
  return event.category === 'question' || event.status === 'needs_action'
}

export function allowed(db: Database, prefs: PushSettings, event: Notice, now: number) {
  if (!prefs.enabled || event.pushPolicy !== 'default' || !prefs.categories[event.category]) return false
  const error = event.category === 'warning' || ['failed', 'partial', 'cancelled'].includes(event.status)
  if ((error && !prefs.errors) || (question(event) && !prefs.questions)) return false
  if (event.status === 'started' && (!prefs.started || !event.operationId)) return false
  if (event.status === 'progress' && !prefs.progress) return false
  if (event.status === 'completed' && !prefs.completed) return false
  const { quietStart, quietEnd } = prefs
  if (!quietStart || !quietEnd) return true
  if (prefs.urgentBypass && event.severity === 'urgent' && (error || question(event))) return true
  const { timezone } = db.query<{ timezone: string }, []>('SELECT timezone FROM blog_settings WHERE id=1').get()!
  const local = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone, hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).format(now)
  return quietStart < quietEnd ? local < quietStart || local >= quietEnd : local >= quietEnd && local < quietStart
}

const stages = {
  started: 'Работа началась', progress: 'Есть новости о ходе работы', completed: 'Работа завершена',
  partial: 'Работа выполнена частично', failed: 'Не удалось завершить работу', needs_action: 'Нужен ваш ответ',
  info: 'Новая запись в Ассистенте', cancelled: 'Работа отменена',
} satisfies Record<AssistantEvent['status'], string>
const metrics = {
  publishedFound: 'Найдено', publishedCreated: 'Добавлено', publishedUpdated: 'Обновлено',
  snapshotsCreated: 'Замеров', checkpointsMeasured: 'Контрольных точек', warningsCount: 'Предупреждений',
}

// Even detailed notifications use only known labels and counters, never free-form producer text.
export function preview(event: Notice & { summary: string | null } | null, detailed: boolean, badge: number) {
  if (!event) return { eventId: null, title: 'Перо', body: 'Тестовое уведомление', category: 'task', badge }
  const { category, status, id: eventId } = event
  const title = detailed ? `Перо · ${categories[category]}` : 'Перо'
  let body: string = stages[status]
  if (detailed) {
    const summary = event.summary && JSON.parse(event.summary)
    const counts = Object.entries(metrics).flatMap(([key, label]) =>
      Number.isSafeInteger(summary?.[key]) && summary[key] >= 0 ? [`${label}: ${summary[key]}`] : [])
    if (counts.length) body += `. ${counts.join(' · ')}`
  }
  return { eventId, title, body, category, badge }
}
