import type { Card, CardSummary, Reference, Settings, Shot } from '@blog/shared'

type Row<T extends { id: string }> = Omit<T, 'id'> & { id?: string; rowKey: string }
export type Draft = Pick<Card,
  'title' | 'channel' | 'notes' | 'format' | 'topicId' | 'priority' | 'decision' | 'decisionReason' |
  'authorRating' | 'productionStage' | 'hook' | 'premise' | 'script' | 'estimatedDurationSec' |
  'effortMinutes' | 'date' | 'time' | 'status'
> & { tags: string; shotPlan: Row<Shot>[]; references: Row<Reference>[] }

export function draftOf(item?: Card): Draft {
  return {
    title: item?.title ?? '', channel: item?.channel ?? 'telegram', notes: item?.notes ?? '',
    format: item?.format ?? null, topicId: item?.topicId ?? null, priority: item?.priority ?? null,
    tags: item?.tags.join(', ') ?? '', decision: item?.decision ?? null, decisionReason: item?.decisionReason ?? null,
    authorRating: item?.authorRating ?? null, productionStage: item?.productionStage ?? null,
    hook: item?.hook ?? null, premise: item?.premise ?? null, script: item?.script ?? null,
    estimatedDurationSec: item?.estimatedDurationSec ?? null, effortMinutes: item?.effortMinutes ?? null,
    shotPlan: item?.shotPlan.map(shot => ({ ...shot, rowKey: shot.id })).sort((a, b) => a.position - b.position) ?? [],
    references: item?.references.map(ref => ({ ...ref, rowKey: ref.id })) ?? [],
    date: item?.date ?? null, time: item?.time ?? null, status: item?.status ?? 'draft',

  }
}

export function withDate(draft: Draft, date: string | null): Draft {
  if (draft.status === 'published') return draft
  if (date === null) return { ...draft, date, time: null, status: 'draft' }
  return { ...draft, date, status: draft.date === null ? 'planned' : draft.status }
}

export function moveShot(shots: Draft['shotPlan'], from: number, to: number) {
  const next = [...shots]
  next.splice(to, 0, ...next.splice(from, 1))
  return next
}

export function changedFields(base: Draft, draft: Draft) {
  return (Object.keys(base) as (keyof Draft)[]).filter(key =>
    base[key] !== draft[key] && (!Array.isArray(base[key]) || JSON.stringify(base[key]) !== JSON.stringify(draft[key])))
}

export function rebaseDraft(base: Draft, draft: Draft, fresh: Draft) {
  const merged = { ...fresh }
  const changed = changedFields(base, draft)
  const schedule = ['date', 'time', 'status']
  const moving = changed.some(key => schedule.includes(key)) && (draft.date === null) !== (fresh.date === null)
  for (const key of Object.keys(base) as (keyof Draft)[]) {
    if (fresh.status === 'published' && (schedule.includes(key) || key === 'productionStage')) continue
    if (changed.includes(key) || (moving && schedule.includes(key))) Object.assign(merged, { [key]: draft[key] })
  }
  // A row deleted remotely no longer has a valid server ID. Keep its edited
  // text as a new row for the author's review, never submit the stale ID.
  function restoreRows<T extends { id?: string }>(rows: T[], current: T[]) {
    if (rows === current) return rows
    const ids = new Set(current.map(row => row.id))
    return rows.map(row => {
      if (!row.id || ids.has(row.id)) return row
      const restored = { ...row }
      delete restored.id
      return restored
    })
  }
  merged.shotPlan = restoreRows(merged.shotPlan, fresh.shotPlan)
  merged.references = restoreRows(merged.references, fresh.references)
  return merged
}

export const nullable = (text: string) => text.trim() ? text : null
export function httpUrl(text: string) {
  try { return ['http:', 'https:'].includes(new URL(text).protocol) } catch { return false }
}

export function cardInput(base: Draft, draft: Draft, creating: boolean, publishedAt: string | null) {
  const changes: Record<string, unknown> = {}
  for (const key of changedFields(base, draft)) {
    const value = draft[key]
    changes[key] = typeof value === 'string' && key !== 'notes' ? nullable(value) : value
  }
  if (draft.estimatedDurationSec !== null && draft.estimatedDurationSec <= 0) throw new Error('Длительность видео должна быть больше нуля.')
  if (creating) Object.assign(changes, { channel: draft.channel, notes: draft.notes, date: draft.date, time: draft.time, status: draft.status })
  if (creating || 'title' in changes) changes.title = draft.title.trim()
  if ('tags' in changes) {
    const tags = draft.tags.split(',').map(tag => tag.trim()).filter(Boolean)
    if (tags.length > 15 || tags.some(tag => tag.length > 140) || new Set(tags.map(tag => tag.toLowerCase())).size !== tags.length) {
      throw new Error('Укажите до 15 уникальных меток через запятую, до 140 символов каждая.')
    }
    changes.tags = tags
  }
  if ('shotPlan' in changes) changes.shotPlan = draft.shotPlan.map(({ rowKey, ...shot }, i) => {
    if (!shot.description.trim()) throw new Error(`Кадр ${i + 1}: добавьте описание.`)
    return { ...shot, position: i + 1, notes: nullable(shot.notes ?? ''), audioOrLine: nullable(shot.audioOrLine ?? '') }
  })
  if ('references' in changes) changes.references = draft.references.map(({ rowKey, ...ref }, i) => {
    if (!ref.label.trim() || !httpUrl(ref.url)) throw new Error(`Референс ${i + 1}: укажите название и ссылку HTTP(S).`)
    return { ...ref, url: ref.url.trim() }
  })

  if ('date' in changes && draft.date === null) Object.assign(changes, { time: null, status: 'draft' })
  if (publishedAt) {
    if (!draft.date) throw new Error('Для факта публикации нужна дата в календаре.')
    Object.assign(changes, { publishedAt, status: 'published', productionStage: 'published' })
  }
  return changes
}

// Probe both sides of a clock change, then round-trip. A gap has no matches;
// a repeated wall-clock minute has two and needs an explicit choice.
export function publicationInstants(local: string, timeZone: string) {
  const format = new Intl.DateTimeFormat('en', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  })
  function wallTime(ms: number) {
    const p = Object.fromEntries(format.formatToParts(ms).map(part => [part.type, part.value]))
    return `${p.year.padStart(4, '0')}-${p.month}-${p.day}T${p.hour}:${p.minute}`
  }
  const target = Date.parse(local + ':00Z')
  if (!Number.isFinite(target)) return []
  const results = new Set<string>()
  for (const probe of [target - 86400000, target + 86400000]) {
    const offset = Date.parse(wallTime(probe) + ':00Z') - probe
    const instant = target - offset
    if (wallTime(instant) === local) results.add(new Date(instant).toISOString())
  }
  return [...results].sort()
}

export function weekOf(date: string) {
  const day = new Date(date + 'T00:00:00Z')
  const weekday = day.getUTCDay() || 7
  const key = (n: number) => new Date(day.getTime() + (n - weekday) * 86400000).toISOString().slice(0, 10)
  return { dateFrom: key(1), dateTo: key(7), weekday }
}

type WeekItem = Pick<CardSummary, 'id' | 'archivedAt' | 'channel' | 'date' | 'time' | 'title'>
export function planWarnings(draft: Draft, id: string | undefined, settings: Settings, items: WeekItem[]) {
  if (!draft.date) return []
  const { dateFrom, dateTo, weekday } = weekOf(draft.date)
  const others = items.filter(i => i.id !== id && !i.archivedAt && i.date && i.date >= dateFrom && i.date <= dateTo)
  const warnings: string[] = []
  if (settings.restWeekdays.includes(weekday)) warnings.push('По настройкам блога это день отдыха.')
  if (others.length + 1 > settings.weeklyTarget) warnings.push(`На неделе будет ${others.length + 1} публикаций. Цель — ${settings.weeklyTarget}.`)
  const collision = draft.time && others.find(i => i.channel === draft.channel && i.date === draft.date && i.time === draft.time)
  if (collision) warnings.push(`На этой площадке в ${draft.time} уже стоит «${collision.title}».`)
  return warnings
}
