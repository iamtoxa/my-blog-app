import { Database } from 'bun:sqlite'
import { expect, test } from 'bun:test'
import { copyFileSync, mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { initAnalytics } from '../src/analytics'
import { initInbox } from '../src/inbox-schema'
import { migrate, migrateV2, migrateV3 } from '../src/migration'
import { ownerReview } from '../src/review'
import { openStore } from '../src/store'

function seedV4(db: Database) {
  db.run('PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0')
  migrateV2(db)
  initAnalytics(db)
  migrateV3(db)
  initInbox(db)
  db.run(`PRAGMA user_version=4;
    CREATE TABLE request_keys(namespace TEXT NOT NULL, key TEXT NOT NULL, fingerprint TEXT NOT NULL, result TEXT NOT NULL,
      PRIMARY KEY(namespace,key));
    INSERT INTO request_keys VALUES('other','old','fingerprint','{}')`)
  const at = '2027-01-01T00:00:00.000Z'
  const idea = crypto.randomUUID(), post = crypto.randomUUID()
  db.query(`INSERT INTO items(id,title,notes,channel,status,createdAt,updatedAt,authorRating,decisionReason)
    VALUES(?,'Идея','Заметки','blog','draft',?,?,0,'Объяснение')`).run(idea, at, at)
  db.query(`INSERT INTO item_comments VALUES(?,?,'owner','До миграции',?,'feedback',NULL)`)
    .run(crypto.randomUUID(), idea, at)
  db.query(`INSERT INTO items(id,title,notes,channel,status,createdAt,updatedAt,date,publishedAt,productionStage,externalMediaId)
    VALUES(?,'Пост','','blog','published',?,?,'2027-01-01',?,'published','linked')`).run(post, at, at, at)
  db.query(`INSERT INTO publication_metric_snapshots(id,capturedAt,ingestedAt,source,itemId,publishedAt,ageMinutes,checkpoint,views)
    VALUES(?,?,?,'manual',?,?,0,'custom',42)`).run(crypto.randomUUID(), at, at, post, at)
  db.query(`INSERT INTO assistant_requests(id,clientRequestId,body,actorKind,threadId,related,status,createdAt,updatedAt,sequence,revision,attempts)
    VALUES(?,?,'Очередь','owner',?,'[]','queued',?,?,1,1,0)`).run(crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID(), at, at)
  return idea
}

function rows(db: Database) {
  return ['items', 'item_comments', 'request_keys', 'publication_metric_snapshots', 'assistant_requests']
    .map(table => db.query(`SELECT * FROM ${table} ORDER BY 1`).all())
}
function verify(db: Database, version: 4 | 5, original: ReturnType<typeof rows>) {
  expect(db.query('PRAGMA user_version').get()).toEqual({ user_version: version })
  expect(db.query('PRAGMA integrity_check').all()).toEqual([{ integrity_check: 'ok' }])
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  expect(rows(db)).toEqual(original)
  expect(db.query("SELECT name FROM sqlite_schema WHERE name IN ('item_reviews','items_review_queue') ORDER BY name").all())
    .toEqual(version === 4 ? [] : [{ name: 'item_reviews' }, { name: 'items_review_queue' }])
}

test('V4 WAL → V5: backup includes committed WAL rows, independent restore migrates again and accepts a legacy idea', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pero-review-'))
  const path = join(dir, 'fixture.sqlite')
  const db = new Database(path, { create: true, strict: true })
  try {
    const itemId = seedV4(db)
    const original = rows(db)
    verify(db, 4, original)
    expect(readdirSync(dir)).toContain('fixture.sqlite-wal')
    migrate(db, path)
    migrate(db, path)
    verify(db, 5, original)
    const backups = readdirSync(dir).filter(name => /^fixture\.sqlite\.pre-v5-.*\.sqlite$/.test(name))
    expect(backups).toHaveLength(1)
    const restored = join(dir, 'restore.sqlite')
    copyFileSync(join(dir, backups[0]), restored)
    const copy = new Database(restored, { readonly: true, strict: true })
    try { verify(copy, 4, original) } finally { copy.close() }
    const input = { action: 'work', expectedRevision: 1, idempotencyKey: 'review', comment: 'Отзыв' }
    const store = openStore(restored)
    try {
      verify(store.db, 5, original)
      expect(await ownerReview(store, 'queue', undefined, undefined, {}).json()).toMatchObject({
        remainingCount: 1, items: [{ id: itemId, decision: null, productionStage: null, authorRating: 0 }] })
      expect(await ownerReview(store, 'apply', itemId, undefined, input).json()).toMatchObject({ action: 'applied' })
    } finally { store.close() }
    const reopened = openStore(restored)
    try {
      const retry = await ownerReview(reopened, 'apply', itemId, undefined, input).json() as { action: string; reviewId: string }
      expect(retry.action).toBe('unchanged')
      expect(await ownerReview(reopened, 'undo', itemId, retry.reviewId, { expectedRevision: 2, idempotencyKey: 'undo' }).json())
        .toMatchObject({ action: 'undone', item: { revision: 3, productionStage: null, decisionReason: 'Объяснение' } })
      expect(reopened.db.query('PRAGMA foreign_key_check').all()).toEqual([])
    } finally { reopened.close() }
    verify(db, 5, original)
  } finally { db.close(); rmSync(dir, { recursive: true, force: true }) }
})

test('V5 DDL failure rolls back the journal and retains V4 data and version for retry', () => {
  const db = new Database(':memory:', { strict: true })
  try {
    seedV4(db)
    const original = rows(db)
    db.run('CREATE INDEX items_review_queue ON items(title)')
    expect(() => migrate(db, ':memory:')).toThrow(/items_review_queue/)
    db.run('DROP INDEX items_review_queue')
    verify(db, 4, original)
    migrate(db, ':memory:')
    verify(db, 5, original)
  } finally { db.close() }
})
