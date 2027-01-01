import { expect, test } from 'bun:test'
import { cardInput, draftOf, moveShot, planWarnings, publicationInstants, rebaseDraft, weekOf, withDate, type Draft } from './EditorDraft'

const idea: Draft = { ...draftOf(), title: 'Перо', notes: 'Заметка', productionStage: 'script' }
const scheduled = withDate(idea, '2027-01-03')

test('quick create has no inferred time, fact, stage, decision or rating', () => {
  const base = draftOf()
  expect(cardInput(base, { ...base, title: '  Идея  ' }, true, null)).toEqual({
    title: 'Идея', channel: 'telegram', notes: '', date: null, time: null, status: 'draft',
  })
})

test('scheduling and returning to ideas do not change production or notes', () => {
  expect(cardInput(idea, scheduled, false, null)).toEqual({ date: '2027-01-03', status: 'planned' })
  expect(cardInput(scheduled, withDate(scheduled, null), false, null)).toEqual({ date: null, time: null, status: 'draft' })
  expect(cardInput(scheduled, { ...scheduled, decision: 'rejected', authorRating: 0 }, false, null)).toEqual({ decision: 'rejected', authorRating: 0 })
  expect(cardInput({ ...idea, hook: 'Сцена' }, { ...idea, hook: '  ' }, false, null)).toEqual({ hook: null })
  expect(() => cardInput(idea, { ...idea, tags: 'Кадр, кадр' }, false, null)).toThrow()
})

test('only explicit actual time records publication and cannot unschedule it', () => {
  const at = '2027-01-02T22:10:00.000Z'
  expect(cardInput(scheduled, scheduled, false, null)).toEqual({})
  expect(cardInput(scheduled, scheduled, false, at)).toEqual({ status: 'published', productionStage: 'published', publishedAt: at })
  expect(() => cardInput(idea, idea, false, at)).toThrow()
  expect(withDate({ ...scheduled, status: 'published' }, null).date).toBe(scheduled.date)
})

test('blog time is independent of browser timezone, including DST gaps and folds', () => {
  expect(publicationInstants('2027-01-03T01:10', 'Europe/Moscow')).toEqual(['2027-01-02T22:10:00.000Z'])
  expect(publicationInstants('2027-01-03T00:00', 'Asia/Kathmandu')).toEqual(['2027-01-02T18:15:00.000Z'])
  expect(publicationInstants('2026-03-08T02:30', 'America/New_York')).toEqual([])
  expect(publicationInstants('2026-11-01T01:30', 'America/New_York')).toEqual(['2026-11-01T05:30:00.000Z', '2026-11-01T06:30:00.000Z'])
})

test('warnings count active records in the ISO week; only exact non-null slots collide', () => {
  expect(weekOf('2027-01-03')).toEqual({ dateFrom: '2026-12-28', dateTo: '2027-01-03', weekday: 7 })
  const settings = { name: 'Перо', weeklyTarget: 1, restWeekdays: [7], officialStartDate: '2026-12-28', timezone: 'Europe/Moscow' }
  const post = { ...scheduled, id: 'a', time: '10:00', archivedAt: null }
  const others = [post, { ...post, id: 'b', archivedAt: '2027-01-01' }, { ...post, id: 'c', date: '2027-01-04' }]
  expect(planWarnings(post, 'a', settings, others)).toHaveLength(1)
  expect(planWarnings(post, undefined, settings, others)).toHaveLength(3)
  expect(planWarnings(scheduled, undefined, settings, [{ ...post, time: null }])).toHaveLength(2)
  expect(planWarnings(post, undefined, settings, [{ ...post, channel: 'vk' }])).toHaveLength(2)
})

test('reorder renumbers shots and sends only persisted IDs; URLs are restricted', () => {
  const shot = { position: 1, description: 'Сцена', durationSec: null, audioOrLine: null, notes: null }
  const ref = { label: 'Пример', url: 'https://example.org/', kind: 'source' as const }
  const shotPlan = moveShot([{ ...shot, id: 's', rowKey: 's' }, { ...shot, rowKey: 'new', description: 'Хук', position: 2 }], 1, 0)
  const references = [{ ...ref, id: 'r', rowKey: 'r' }, { ...ref, rowKey: 'new' }]
  expect(cardInput(idea, { ...idea, shotPlan, references }, false, null)).toEqual({
    shotPlan: [{ ...shot, description: 'Хук' }, { ...shot, position: 2, id: 's' }], references: [{ ...ref, id: 'r' }, ref],
  })
  expect(() => cardInput(idea, { ...idea, references: [{ ...ref, rowKey: 'new', url: 'javascript:example()' }] }, false, null)).toThrow()
})

test('reload preserves edited text and picks up independent changes and publication locks', () => {
  const local = { ...idea, script: 'Мой сценарий', notes: 'Мои заметки' }
  const fresh: Draft = { ...scheduled, script: 'Другой сценарий', title: 'Новый заголовок', status: 'published', productionStage: 'published' }
  const restored = rebaseDraft(idea, local, fresh)
  expect(restored.title).toBe(fresh.title)
  expect(cardInput(fresh, restored, false, null)).toEqual({ script: local.script, notes: local.notes })
  expect(rebaseDraft(scheduled, local, fresh).status).toBe('published')
})

test('reload preserves independent calendar changes and recovers a remotely removed reference without a stale ID', () => {
  const ref = { id: 'ref', rowKey: 'ref', label: 'Текст', url: 'https://example.org/', kind: 'source' as const }
  const previous = { ...scheduled, references: [ref] }
  const local = { ...previous, date: '2027-01-04', references: [{ ...ref, label: 'Правка' }] }
  const fresh = { ...scheduled, time: '09:00' }
  const restored = rebaseDraft(previous, local, fresh)
  expect(restored.time).toBe('09:00')
  expect(cardInput(fresh, restored, false, null)).toEqual({
    date: '2027-01-04', references: [{ label: 'Правка', url: ref.url, kind: 'source' }],
  })
})
