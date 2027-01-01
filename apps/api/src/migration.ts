import { Database } from 'bun:sqlite'
import { writeFileSync } from 'node:fs'
import { initInbox } from './inbox-schema'
import { initReview } from './review-schema'
import { cleanup as cleanupArtifacts, initArtifacts } from './artifacts'
import { initPush } from './push-queue'
import { assistantCategories, assistantStatuses } from '@blog/shared'

const additions = {
  updatedAt: "TEXT NOT NULL DEFAULT ''",
  revision: 'INTEGER NOT NULL DEFAULT 1 CHECK (revision >= 1)',
  format: 'TEXT',
  topicId: 'TEXT REFERENCES topics(id)',
  tags: "TEXT NOT NULL DEFAULT '[]' CHECK (json_type(tags) = 'array')",
  hook: 'TEXT',
  premise: 'TEXT',
  script: 'TEXT',
  shotPlan: "TEXT NOT NULL DEFAULT '[]' CHECK (json_type(shotPlan) = 'array')",
  references: `TEXT NOT NULL DEFAULT '[]' CHECK (json_type("references") = 'array')`,
  priority: 'TEXT',
  decision: 'TEXT',
  authorRating: 'INTEGER CHECK (authorRating BETWEEN 0 AND 10)',
  decisionReason: 'TEXT',
  productionStage: 'TEXT',
  estimatedDurationSec: 'REAL CHECK (estimatedDurationSec > 0)',
  effortMinutes: 'INTEGER CHECK (effortMinutes >= 0)',
  origin: "TEXT NOT NULL DEFAULT 'legacy'",
  archivedAt: 'TEXT',
  externalPlatform: 'TEXT',
  externalAccountId: 'TEXT',
  externalAccountHandle: 'TEXT',
  externalMediaId: 'TEXT',
  permalink: 'TEXT',
  publishedAt: 'TEXT',
  caption: 'TEXT',
  importedAt: 'TEXT',
}

// Serialize the committed SQLite snapshot (including WAL pages), not just the main file.
// BEGIN IMMEDIATE prevents another writer changing it between backup and migration.
function backup(db: Database, path: string, version: number) {
  const target = `${path}.pre-v${Math.max(2, version + 1)}-${crypto.randomUUID()}.sqlite`
  writeFileSync(target, db.serialize(), { flag: 'wx', mode: 0o600, flush: true })
  const copy = new Database(target, { readonly: true, strict: true })
  try {
    if (copy.query<{ integrity_check: string }, []>('PRAGMA integrity_check').get()?.integrity_check !== 'ok') {
      throw new Error('Не удалось проверить резервную копию SQLite')
    }
  } finally {
    copy.close()
  }
}

export function migrate(db: Database, path: string) {
  db.run('PRAGMA foreign_keys = ON')
  db.transaction(() => {
    const version = db.query<{ user_version: number }, []>('PRAGMA user_version').get()!.user_version
    if (version === 5) return cleanupArtifacts(db, new Date().toISOString())
    if (version > 5) throw new Error('Версия базы данных новее поддерживаемой')
    const legacy = db.query("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'items'").get()
    if (legacy && path && path !== ':memory:') backup(db, path, version)
    if (version < 2) migrateV2(db)
    if (version < 3) migrateV3(db)
    if (version < 4) initInbox(db)
    initReview(db)
    db.run('PRAGMA user_version = 5')
  }).immediate()
}

export function migrateV3(db: Database) {
    db.run(`CREATE TABLE assistant_events (
      seq INTEGER PRIMARY KEY, id TEXT NOT NULL UNIQUE,
      category TEXT NOT NULL CHECK(category IN ('${assistantCategories.join("','")}')),
      status TEXT NOT NULL CHECK(status IN ('${assistantStatuses.join("','")}')),
      severity TEXT NOT NULL CHECK(severity IN ('info','success','attention','urgent')),
      title TEXT NOT NULL CHECK(length(title) BETWEEN 1 AND 140), body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 10000),
      createdAt TEXT NOT NULL, occurredAt TEXT NOT NULL, readAt TEXT,
      actorKind TEXT NOT NULL CHECK(actorKind IN ('producer','owner','system')), operationId TEXT,
      pushPolicy TEXT NOT NULL CHECK(pushPolicy IN ('default','silent')),
      related TEXT NOT NULL CHECK(json_type(related)='array'), summary TEXT NOT NULL CHECK(json_type(summary)='object')
    ) STRICT;
    CREATE INDEX assistant_recent ON assistant_events(occurredAt DESC,seq DESC);
    CREATE INDEX assistant_unread ON assistant_events(seq) WHERE readAt IS NULL;
    CREATE INDEX assistant_operation ON assistant_events(operationId,occurredAt DESC,seq DESC);
    CREATE INDEX assistant_rate ON assistant_events(actorKind,createdAt)`)
    initPush(db)
    initArtifacts(db)
    db.run('PRAGMA user_version = 3')
}

export function migrateV2(db: Database) {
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
    );
    CREATE TABLE topics (
      id TEXT PRIMARY KEY NOT NULL, name TEXT NOT NULL, description TEXT,
      color TEXT, sortOrder INTEGER NOT NULL, archivedAt TEXT
    );
    CREATE TABLE blog_settings (
      id INTEGER PRIMARY KEY CHECK (id = 1), name TEXT NOT NULL, timezone TEXT NOT NULL,
      officialStartDate TEXT NOT NULL, weeklyTarget INTEGER NOT NULL CHECK (weeklyTarget >= 0),
      restWeekdays TEXT NOT NULL CHECK (json_type(restWeekdays) = 'array')
    );
    INSERT INTO blog_settings VALUES (1, 'Перо', 'Europe/Moscow', '2026-12-28', 6, '[7]');
    CREATE TABLE item_comments (
      id TEXT PRIMARY KEY NOT NULL, itemId TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      authorKind TEXT NOT NULL, body TEXT NOT NULL, createdAt TEXT NOT NULL, kind TEXT NOT NULL,
      idempotencyKey TEXT
    );
    CREATE TABLE item_events (
      id TEXT PRIMARY KEY NOT NULL, itemId TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      field TEXT NOT NULL, oldValue TEXT, newValue TEXT, source TEXT NOT NULL, timestamp TEXT NOT NULL
    )`)
    const topic = db.query('INSERT INTO topics (id, name, sortOrder) VALUES (?, ?, ?)')
    for (const [order, name] of ['Атмосфера дня', 'Технологии', 'Видеоигры', 'Эксперимент'].entries()) {
      topic.run(crypto.randomUUID(), name, order)
    }
    // ALTER preserves the original CHECK and rowids used by V1 ordering.
    for (const [field, definition] of Object.entries(additions)) {
      db.run(`ALTER TABLE items ADD COLUMN "${field}" ${definition}`)
    }
    db.run(`UPDATE items SET updatedAt = createdAt,
        productionStage = CASE WHEN status = 'published' THEN 'published' END;
      CREATE INDEX comments_by_item ON item_comments(itemId, createdAt DESC, id DESC);
      CREATE INDEX events_by_item ON item_events(itemId);
      CREATE INDEX items_created ON items(archivedAt, createdAt DESC, id DESC);
      CREATE INDEX items_updated ON items(archivedAt, updatedAt DESC, id DESC);
      CREATE INDEX items_date ON items(date, time, id);
      CREATE INDEX items_channel ON items(channel, date, time);
      CREATE INDEX items_status ON items(status);
      CREATE INDEX items_stage ON items(productionStage);
      CREATE INDEX items_topic ON items(topicId);
      CREATE INDEX items_decision ON items(decision);
      CREATE INDEX items_permalink ON items(permalink) WHERE permalink IS NOT NULL;
      CREATE UNIQUE INDEX items_external_id ON items(externalPlatform, externalAccountId, externalMediaId)
        WHERE externalPlatform IS NOT NULL AND externalAccountId IS NOT NULL AND externalMediaId IS NOT NULL;
      PRAGMA user_version = 2`)
}
