import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrate } from '../src/migration'

function fixture(path: string) {
  const db = new Database(path, { create: true, strict: true })
  db.run('PRAGMA journal_mode = WAL')
  db.run(`CREATE TABLE items (
    id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, notes TEXT NOT NULL, channel TEXT NOT NULL,
    date TEXT, time TEXT, status TEXT NOT NULL, createdAt TEXT NOT NULL,
    CHECK (date IS NOT NULL OR (time IS NULL AND status = 'draft'))
  )`)
  const add = db.query(`INSERT INTO items VALUES (?, ?, ?, 'instagram', ?, ?, ?, '2026-12-29T13:00:00.000Z')`)
  add.run(crypto.randomUUID(), 'Идея', 'Первая строка\nВторая', null, null, 'draft')
  add.run(crypto.randomUUID(), 'План', '', '2027-01-03', '11:30', 'planned')
  add.run(crypto.randomUUID(), 'Фото', 'https://www.instagram.com/p/ABC/', '2026-12-19', '14:00', 'published')
  return db
}

const rows = (db: Database) => db.query(`SELECT id, title, notes, channel, date, time, status, createdAt
  FROM items ORDER BY rowid`).all()

test('migrate a live WAL V1 fixture once, then recover the untouched V1 backup on a separate path', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pero-recovery-'))
  const path = join(dir, 'old.sqlite')
  let db = fixture(path)
  try {
    const original = rows(db)
    migrate(db, path)
    expect(rows(db)).toEqual(original)
    expect(db.query(`SELECT updatedAt = createdAt AS same, revision, productionStage, publishedAt, origin,
      topicId FROM items ORDER BY rowid`).all()).toEqual([null, null, 'published'].map(productionStage => ({
      same: 1, revision: 1, productionStage, publishedAt: null, origin: 'legacy', topicId: null,
    })))
    expect(() => db.run("UPDATE items SET time = '10:00' WHERE date IS NULL")).toThrow()
    const topics = db.query('SELECT * FROM topics ORDER BY sortOrder').all()
    expect(topics).toHaveLength(4)
    db.close()
    db = new Database(path, { strict: true })
    migrate(db, path)
    expect(rows(db)).toEqual(original)
    expect(db.query('SELECT * FROM topics ORDER BY sortOrder').all()).toEqual(topics)
    const files = readdirSync(dir).filter(name => name.includes('.pre-v2-') && name.endsWith('.sqlite'))
    expect(files).toHaveLength(1)
    const recovery = join(dir, 'recovered.sqlite')
    copyFileSync(join(dir, files[0]), recovery)
    const copy = new Database(recovery, { strict: true })
    try {
      expect(copy.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
      expect(copy.query('PRAGMA user_version').get()).toEqual({ user_version: 0 })
      expect(copy.query('SELECT * FROM items ORDER BY rowid').all()).toEqual(original)
      migrate(copy, recovery)
      expect(rows(copy)).toEqual(original)
    } finally {
      copy.close()
    }
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a failed migration rolls back schema, version and data', () => {
  const db = fixture(':memory:')
  try {
    const original = rows(db)
    db.run('CREATE INDEX items_date ON items(title)')
    expect(() => migrate(db, ':memory:')).toThrow()
    expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: 0 })
    expect(db.query('SELECT * FROM items ORDER BY rowid').all()).toEqual(original)
    db.run('DROP INDEX items_date')
    migrate(db, ':memory:')
    expect(rows(db)).toEqual(original)
  } finally {
    db.close()
  }
})
