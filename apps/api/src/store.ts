import { Database } from 'bun:sqlite'
import type { Item, ItemInput } from '@blog/shared'

const filters = {
  all: '1',
  idea: 'date IS NULL',
  publication: 'date IS NOT NULL',
} as const

type Kind = keyof typeof filters

export function openStore(path: string) {
  const db = new Database(path, { create: true, strict: true })
  db.run('PRAGMA busy_timeout = 5000')
  db.run(`CREATE TABLE IF NOT EXISTS items (
    id TEXT PRIMARY KEY NOT NULL,
    title TEXT NOT NULL,
    notes TEXT NOT NULL,
    channel TEXT NOT NULL,
    date TEXT,
    time TEXT,
    status TEXT NOT NULL,
    createdAt TEXT NOT NULL,
    CHECK (date IS NOT NULL OR (time IS NULL AND status = 'draft'))
  )`)

  function list(kind: Kind = 'all') {
    return db.query<Item, []>(`SELECT * FROM items WHERE ${filters[kind]} ORDER BY rowid DESC`).all()
  }

  function get(id: string, kind: Kind = 'all') {
    return db.query<Item, [string]>(`SELECT * FROM items WHERE id = ? AND ${filters[kind]}`).get(id)
  }

  function create(input: ItemInput): Item {
    const item = { ...input, id: crypto.randomUUID(), createdAt: new Date().toISOString() }
    db.query(`INSERT INTO items (id, title, notes, channel, date, time, status, createdAt)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)`).run(
      item.id, item.title, item.notes, item.channel, item.date, item.time, item.status, item.createdAt,
    )
    return item
  }

  // Keep the kind check and partial MCP edits in the same write transaction as the update.
  const update = db.transaction((id: string, changes: Partial<ItemInput>, kind: Kind = 'all') => {
    const current = get(id, kind)
    if (!current) return null
    const item = { ...current, ...changes }
    db.query(`UPDATE items SET title = ?, notes = ?, channel = ?, date = ?, time = ?, status = ?
              WHERE id = ?`).run(
      item.title, item.notes, item.channel, item.date, item.time, item.status, id,
    )
    return item
  })

  function remove(id: string, kind: Kind = 'all') {
    return db.query(`DELETE FROM items WHERE id = ? AND ${filters[kind]}`).run(id).changes > 0
  }

  return { list, get, create, update: update.immediate, remove, close: () => db.close() }
}

export type Store = ReturnType<typeof openStore>
