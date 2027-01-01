import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initAnalytics } from '../src/analytics'
import { artifactFile } from '../src/artifacts'
import { migrate, migrateV2, migrateV3 } from '../src/migration'

const pdf = Buffer.from('%PDF-1.7\n%\xff\xfe\n%%EOF\n', 'latin1')
function seedV3(db: Database) {
  db.run('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0')
  migrateV2(db)
  initAnalytics(db)
  migrateV3(db)
  const at = '2025-01-01T00:00:00.000Z'
  const captured = '2025-01-02T00:00:00.000Z'
  const itemId = crypto.randomUUID(), artifactId = crypto.randomUUID()
  const add = db.query(`INSERT INTO items(id,title,notes,channel,date,status,createdAt,updatedAt,script,publishedAt)
    VALUES(?,?,'Заметки','blog',?,?,?,?,'Сценарий',?)`)
  add.run(crypto.randomUUID(), 'Идея', null, 'draft', at, at, null)
  add.run(itemId, 'Публикация', '2025-01-01', 'published', at, at, at)
  db.query(`INSERT INTO publication_metric_snapshots(id,capturedAt,ingestedAt,source,itemId,publishedAt,ageMinutes,checkpoint,views)
    VALUES(?,?,?,'manual',?,?,1440,'h24',17)`).run(crypto.randomUUID(), captured, captured, itemId, at)
  db.query(`INSERT INTO account_metric_snapshots(id,capturedAt,ingestedAt,source,platform,accountId,followers)
    VALUES(?,?,?,'manual','instagram','fixture',42)`).run(crypto.randomUUID(), captured, captured)
  db.query(`INSERT INTO assistant_artifacts(id,uploadId,actorKind,idempotencyKey,createdAt,fileName,mimeType,sizeBytes,sha256,bytesReceived,status)
    VALUES(?,?,'producer','pdf',?,'report.pdf','application/pdf',?,?,?,'ready')`)
    .run(artifactId, crypto.randomUUID(), captured, pdf.length, Bun.CryptoHasher.hash('sha256', pdf, 'hex'), pdf.length)
  const chunk = db.query('INSERT INTO assistant_artifact_chunks(artifactId,idx,data) VALUES(?,?,?)')
  chunk.run(artifactId, 0, pdf.subarray(0, 7))
  chunk.run(artifactId, 1, pdf.subarray(7))
  const related = JSON.stringify([{ kind: 'item', id: itemId }, { kind: 'artifact', id: artifactId }])
  db.query(`INSERT INTO assistant_events(id,category,status,severity,title,body,createdAt,occurredAt,readAt,actorKind,pushPolicy,related,summary)
    VALUES(?,'analysis','completed','success','Отчёт','Готово',?,?,?,'producer','default',?,'{"snapshotsCreated":1}')`)
    .run(crypto.randomUUID(), captured, captured, captured, related)
  db.query(`INSERT INTO push_subscriptions(id,endpoint,p256dh,auth,label,createdAt,lastCheckedAt,active,sinceSeq)
    VALUES(?,'mock','mock','mock','Телефон',?,?,1,1)`).run(crypto.randomUUID(), captured, captured)
  return artifactId
}

function rows(db: Database) {
  const tables = ['items', 'publication_metric_snapshots', 'account_metric_snapshots', 'assistant_events',
    'assistant_artifacts', 'assistant_artifact_chunks', 'push_subscriptions', 'push_settings']
  return Object.fromEntries(tables.map(table => [table, db.query(`SELECT * FROM ${table} ORDER BY 1,2`).all()]))
}
function verify(db: Database, version: number, original: ReturnType<typeof rows>) {
  expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: version })
  expect(db.query('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }])
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  expect(rows(db)).toEqual(original)
  const names = db.query(`SELECT name FROM sqlite_schema WHERE name IN
    ('assistant_requests','assistant_request_transitions','assistant_signals','inbox_fifo','inbox_single_claim') ORDER BY name`).all()
  expect(names).toEqual(version === 3 ? [] : ['assistant_request_transitions', 'assistant_requests', 'assistant_signals',
    'inbox_fifo', 'inbox_single_claim'].map(name => ({ name })))
}

test('V3 WAL → V4: one verified backup, idempotent restart and independent restore with intact history and PDF', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pero-inbox-v4-'))
  const path = join(dir, 'fixture.sqlite')
  let db = new Database(path, { create: true, strict: true })
  try {
    const artifactId = seedV3(db)
    const original = rows(db)
    verify(db, 3, original)
    expect(readdirSync(dir)).toContain('fixture.sqlite-wal')
    migrate(db, path)
    verify(db, 4, original)
    db.close()
    db = new Database(path, { strict: true })
    migrate(db, path)
    verify(db, 4, original)
    expect(Buffer.from(await artifactFile(db, artifactId, false).arrayBuffer())).toEqual(pdf)
    const backups = readdirSync(dir).filter(name => name.startsWith('fixture.sqlite.pre-v4-') && name.endsWith('.sqlite'))
    expect(backups).toHaveLength(1)
    const recovery = join(dir, 'restored.sqlite')
    copyFileSync(join(dir, backups[0]), recovery)
    const restored = new Database(recovery, { strict: true })
    try {
      verify(restored, 3, original)
      expect(Buffer.from(await artifactFile(restored, artifactId, false).arrayBuffer())).toEqual(pdf)
      migrate(restored, recovery)
      verify(restored, 4, original)
      expect(Buffer.from(await artifactFile(restored, artifactId, false).arrayBuffer())).toEqual(pdf)
    } finally { restored.close() }
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('V4 DDL failure rolls back partial tables and indexes, preserving V3 for retry', () => {
  const db = new Database(':memory:', { strict: true })
  try {
    seedV3(db)
    const original = rows(db)
    db.run('CREATE INDEX inbox_history ON items(title)')
    const schema = db.query('SELECT name,sql FROM sqlite_schema ORDER BY name')
    const before = schema.all()
    expect(() => migrate(db, ':memory:')).toThrow(/inbox_history/)
    expect(schema.all()).toEqual(before)
    verify(db, 3, original)
    db.run('DROP INDEX inbox_history')
    migrate(db, ':memory:')
    verify(db, 4, original)
  } finally { db.close() }
})
