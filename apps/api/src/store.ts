import { Database } from 'bun:sqlite'
import type { Card, Item, ItemInput, Settings } from '@blog/shared'
import { fail, type Actor } from './domain'
import { migrate } from './migration'
import { instagramLink } from './permalink'
import { readCard, v1Columns } from './core-queries'
import { blankToNull, internal, unique } from './core-validation'
import { itemInput } from './validation'

const filters = { all: '1', idea: 'date IS NULL', publication: 'date IS NOT NULL' } as const
type Kind = keyof typeof filters
const editable = internal.partial()
type Write = Partial<Card> | ReturnType<typeof editable.parse>
const v1Changes = itemInput.shape
const tracked = ['decision', 'authorRating', 'decisionReason', 'productionStage', 'status', 'date', 'time', 'publishedAt', 'archivedAt'] as const

function childId(input: string | undefined, previous: { id: string }[] | undefined): string {
  if (!input) return crypto.randomUUID()
  if (!previous?.some(child => child.id === input)) fail('INVALID_ARGUMENT', 'Неизвестный ID кадра или ссылки')
  return input
}

function normalize(input: Write, previous?: Card): Partial<Card> {
  const parsed = editable.safeParse(input)
  if (!parsed.success) fail('INVALID_ARGUMENT', 'Некорректные поля карточки')
  const { shotPlan, references, ...fields } = parsed.data
  for (const key of Object.keys(fields) as (keyof typeof fields)[]) {
    if (fields[key] === undefined) delete fields[key]
  }
  if (fields.publishedAt) fields.publishedAt = new Date(fields.publishedAt).toISOString()
  if (fields.permalink !== undefined) {
    const url = fields.permalink ? new URL(fields.permalink) : null
    if (url) {
      url.hash = ''
      for (const key of [...url.searchParams.keys()]) {
        if (/^(utm_.*|igsh|igshid|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key)
      }
    }
    fields.permalink = url ? instagramLink(url.href) ?? url.href : null
  }
  for (const key of ['hook', 'premise', 'script', 'decisionReason', 'externalAccountHandle', 'caption'] as const) {
    if (fields[key] !== undefined) fields[key] = blankToNull(fields[key])
  }
  const changes: Partial<Card> = fields
  if (shotPlan) {
    changes.shotPlan = shotPlan.map(s => ({ ...s, id: childId(s.id, previous?.shotPlan),
      durationSec: s.durationSec ?? null, audioOrLine: blankToNull(s.audioOrLine ?? null), notes: blankToNull(s.notes ?? null),
    }))
    if (!unique(changes.shotPlan.map(s => s.id))) fail('INVALID_ARGUMENT', 'Повторяющийся ID кадра')
  }
  if (references) {
    changes.references = references.map(r => ({ ...r, id: childId(r.id, previous?.references) }))
    if (!unique(changes.references.map(r => r.id))) fail('INVALID_ARGUMENT', 'Повторяющийся ID ссылки')
  }
  return changes
}

function asItem({ id, title, notes, channel, date, time, status, createdAt }: Card): Item {
  return { id, title, notes, channel, date, time, status, createdAt }
}

function columnsOf(fields: Partial<Card>) {
  return (Object.keys(fields) as (keyof Card)[]).filter(key => fields[key] !== undefined)
}
function bind(value: Card[keyof Card] | undefined) {
  return Array.isArray(value) ? JSON.stringify(value) : value ?? null
}

export function openStore(path: string) {
  const db = new Database(path, { create: true, strict: true })
  try {
    db.run('PRAGMA busy_timeout = 5000')
    migrate(db, path)
    db.run(`CREATE TABLE IF NOT EXISTS request_keys (
      namespace TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY(namespace,key))`)
    // SQLite's built-in lower() only handles ASCII.
    db.function('fold', value => typeof value === 'string' ? value.toLowerCase() : '')
  } catch (error) {
    db.close()
    throw error
  }

  function settings(): Settings {
    const row = db.query<Omit<Settings, 'restWeekdays'> & { restWeekdays: string }, []>(
      'SELECT name, timezone, officialStartDate, weeklyTarget, restWeekdays FROM blog_settings WHERE id = 1').get()!
    return { ...row, restWeekdays: JSON.parse(row.restWeekdays) }
  }
  const read = (id: string) => readCard(db, id)

  function hasMeasurements(id: string) {
    return db.query("SELECT 1 FROM sqlite_schema WHERE name='publication_metric_snapshots'").get() &&
      db.query('SELECT 1 FROM publication_metric_snapshots WHERE itemId=? LIMIT 1').get(id)
  }

  function validate(card: Card, changes: Partial<Card>, previous?: Card, v1 = false) {
    if ((card.externalPlatform && card.channel !== card.externalPlatform) ||
      (previous && previous.channel !== card.channel && hasMeasurements(card.id))) {
      fail('INVALID_ARGUMENT', 'Нельзя сменить площадку для привязанной публикации или карточки с замерами')
    }
    if (previous?.externalMediaId && previous.permalink !== card.permalink && !changes.importedAt) {
      fail('INVALID_ARGUMENT', 'Обновите ссылку привязанной публикации через импорт')
    }
    if (card.date === null && (card.time !== null || card.status !== 'draft')) {
      fail('INVALID_ARGUMENT', 'Идея должна иметь статус draft и не может содержать время')
    }
    if (card.status === 'published') {
      if (changes.productionStage !== undefined && changes.productionStage !== 'published') {
        fail('INVALID_ARGUMENT', 'У публикации должна быть стадия published')
      }
      if (!card.publishedAt && !v1 && (previous?.status !== 'published' || previous.publishedAt)) {
        fail('INVALID_ARGUMENT', 'Укажите фактическое время публикации в UTC')
      }
      card.productionStage = 'published'
    } else if (card.productionStage === 'published' || card.publishedAt !== null) {
      fail('INVALID_ARGUMENT', 'Подтвердите публикацию через статус published и фактическое время')
    }
    if (card.topicId && card.topicId !== previous?.topicId &&
      !db.query('SELECT 1 FROM topics WHERE id = ? AND archivedAt IS NULL').get(card.topicId)) {
      fail('INVALID_ARGUMENT', 'Направление не найдено или в архиве')
    }
    if (card.externalPlatform && card.externalAccountId && card.externalMediaId && db.query(`SELECT 1 FROM items
      WHERE externalPlatform = ? AND externalAccountId = ? AND externalMediaId = ? AND id <> ?`)
      .get(card.externalPlatform, card.externalAccountId, card.externalMediaId, card.id)) {
      fail('CONFLICT', 'Внешняя публикация уже связана с другой карточкой', previous?.revision)
    }
  }

  function record(card: Card, actor: Actor, previous?: Card) {
    for (const field of tracked) {
      const before = previous?.[field] ?? null
      const after = card[field]
      if (before === after || (!previous && field === 'status' && after !== 'published')) continue
      db.query(`INSERT INTO item_events (id, itemId, field, oldValue, newValue, source, timestamp)
        VALUES (?, ?, ?, ?, ?, ?, ?)`).run(crypto.randomUUID(), card.id, field, before, after, actor, card.updatedAt)
    }
  }

  function add(input: Write, source: Actor, v1: boolean): Card {
    const fields = normalize(input)
    if (!fields.title || !fields.channel) fail('INVALID_ARGUMENT', 'Укажите заголовок и канал')
    const now = new Date().toISOString()
    const card: Card = {
      notes: '', date: null, time: null, status: fields.date ? 'planned' : 'draft',
      format: null, topicId: null, tags: [], hook: null, premise: null, script: null, shotPlan: [], references: [],
      priority: null, decision: null, authorRating: null, decisionReason: null, productionStage: null,
      estimatedDurationSec: null, effortMinutes: null, origin: source === 'producer' ? 'producer' : 'manual',
      archivedAt: null, externalPlatform: null, externalAccountId: null, externalAccountHandle: null,
      externalMediaId: null, permalink: null, publishedAt: null, caption: null, importedAt: null,
      ...fields, title: fields.title, channel: fields.channel, id: crypto.randomUUID(), createdAt: now, updatedAt: now, revision: 1,
    }
    validate(card, fields, undefined, v1)
    const names = columnsOf(card)
    db.query(`INSERT INTO items (${names.map(key => `"${key}"`).join(', ')})
      VALUES (${names.map(() => '?').join(', ')})`).run(...names.map(key => bind(card[key])))
    record(card, source)
    return card
  }

  function change(id: string, input: Write, expectedRevision: number, source: Actor, mode: 'v1' | 'v2' | 'correction' | 'review'): Card {
    const current = read(id)
    if (expectedRevision !== current.revision) fail('CONFLICT', 'Карточка уже изменена', current.revision)
    const fields = normalize(input, current)
    const card = { ...current, ...fields }
    if (mode === 'correction') {
      if (source !== 'owner') fail('FORBIDDEN', 'Только автор может исправить факт публикации')
      if (current.status !== 'published') fail('INVALID_ARGUMENT', 'Запись не опубликована')
    } else if (current.status === 'published' && (!card.date || card.status !== 'published')) {
      fail('CONFLICT', 'Сначала подтвердите исправление факта публикации', current.revision)
    }
    validate(card, fields, current, mode === 'v1')
    const changed = columnsOf({ ...fields, productionStage: card.productionStage })
      .filter(key => !Bun.deepEquals(current[key], card[key]))
    // Re-deferring a deferred idea still consumes the revision, but creates no field events.
    if (!changed.length && mode !== 'review') return current
    card.revision++
    card.updatedAt = new Date().toISOString()
    // Column names only come from the strict internal schema, never directly from client keys.
    const assignments = [...changed, 'revision', 'updatedAt'].map(key => `"${key}" = ?`)
    const result = db.query(`UPDATE items SET ${assignments.join(', ')} WHERE id = ? AND revision = ?`)
      .run(...changed.map(key => bind(card[key])), card.revision, card.updatedAt, id, expectedRevision)
    if (!result.changes) fail('CONFLICT', 'Карточка уже изменена', read(id).revision)
    record(card, source, current)
    return card
  }

  const insert = (input: Write, source: Actor) => add(input, source, false)
  const patch = (id: string, changes: Write, expectedRevision: number, source: Actor, mode: 'v2' | 'review' = 'v2') =>
    change(id, changes, expectedRevision, source, mode)
  const correctPublication = (id: string, expectedRevision: number, source: Actor) =>
    change(id, { status: 'planned', productionStage: null, publishedAt: null }, expectedRevision, source, 'correction')

  function list(kind: Kind = 'all') {
    return db.query<Item, []>(`SELECT ${v1Columns} FROM items WHERE archivedAt IS NULL AND ${filters[kind]} ORDER BY rowid DESC`).all()
  }
  function get(id: string, kind: Kind = 'all') {
    return db.query<Item, [string]>(`SELECT ${v1Columns} FROM items WHERE id = ? AND archivedAt IS NULL AND ${filters[kind]}`).get(id)
  }
  const create = db.transaction((input: ItemInput, source: Actor = 'owner') => asItem(add(itemInput.parse(input), source, true)))
  const update = db.transaction((id: string, changes: Partial<ItemInput>, kind: Kind = 'all', source: Actor = 'owner') => {
    const current = db.query<{ revision: number }, [string]>(`SELECT revision FROM items
      WHERE id = ? AND archivedAt IS NULL AND ${filters[kind]}`).get(id)
    if (!current) return null
    const allowed = Object.fromEntries(Object.entries(changes).filter(([key]) => Object.hasOwn(v1Changes, key)))
    return asItem(change(id, allowed, current.revision, source, 'v1'))
  })
  const remove = db.transaction((id: string, kind: Kind = 'all') => {
    if (!get(id, kind)) return false
    if (hasMeasurements(id)) fail('CONFLICT', 'У записи есть замеры. Сохраните историю, переместив карточку в архив.')
    return db.query('DELETE FROM items WHERE id = ?').run(id).changes > 0
  })

  return { db, read, insert, patch, correctPublication, settings, list, get,
    create: create.immediate, update: update.immediate, remove: remove.immediate, close: () => db.close() }
}

export type Store = ReturnType<typeof openStore>
