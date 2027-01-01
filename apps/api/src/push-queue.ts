import type { AssistantEvent } from '@blog/shared'
import type { Database } from 'bun:sqlite'
import { fail } from './domain'
import { allowed, defaults, question, settings } from './push-policy'

export function initPush(db: Database) {
  db.transaction(() => {
    db.run(`CREATE TABLE IF NOT EXISTS push_settings (
        id INTEGER PRIMARY KEY CHECK(id=1), value TEXT NOT NULL CHECK(json_valid(value)),
        nextTestAt INTEGER NOT NULL DEFAULT 0, nextSendAt INTEGER NOT NULL DEFAULT 0
      );
      CREATE TABLE IF NOT EXISTS push_subscriptions (
        id TEXT PRIMARY KEY NOT NULL, owner TEXT NOT NULL DEFAULT 'owner' CHECK(owner='owner'),
        endpoint TEXT NOT NULL UNIQUE, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
        label TEXT NOT NULL, createdAt TEXT NOT NULL, lastCheckedAt TEXT NOT NULL, lastAcceptedAt TEXT,
        active INTEGER NOT NULL CHECK(active IN (0,1)), revokedAt TEXT, sinceSeq INTEGER NOT NULL,
        CHECK(active = (revokedAt IS NULL))
      );
      CREATE TABLE IF NOT EXISTS push_outbox (
        id INTEGER PRIMARY KEY, eventId TEXT REFERENCES assistant_events(id),
        subscriptionId TEXT NOT NULL REFERENCES push_subscriptions(id) ON DELETE CASCADE,
        state TEXT NOT NULL DEFAULT 'queued' CHECK(state IN
          ('queued','sending','accepted','retry_wait','permanent_failed','skipped')),
        attempts INTEGER NOT NULL DEFAULT 0 CHECK(attempts >= 0), nextAttemptAt INTEGER NOT NULL,
        createdAt INTEGER NOT NULL, updatedAt INTEGER NOT NULL, expiresAt INTEGER NOT NULL,
        lease TEXT, lastError TEXT, UNIQUE(eventId,subscriptionId), CHECK((state='sending') = (lease IS NOT NULL))
      );
      CREATE INDEX IF NOT EXISTS push_ready ON push_outbox(nextAttemptAt)
        WHERE state IN ('queued','sending','retry_wait');
      CREATE INDEX IF NOT EXISTS push_device ON push_outbox(subscriptionId);
      CREATE INDEX IF NOT EXISTS push_history ON push_outbox(updatedAt)
        WHERE state IN ('accepted','permanent_failed','skipped')`)
    db.query('INSERT OR IGNORE INTO push_settings(id,value) VALUES(1,?)').run(JSON.stringify(defaults))
  })()
}

// Keep at most 1,000 pending and 5,000 total rows. Only trim finished deliveries, never events.
function capacity(db: Database) {
  const { count } = db.query<{ count: number }, []>(`SELECT count(*) AS count FROM push_outbox
    WHERE state IN ('queued','sending','retry_wait')`).get()!
  if (count >= 1000) return 0
  db.run(`DELETE FROM push_outbox WHERE id IN (SELECT id FROM push_outbox
    WHERE state IN ('accepted','permanent_failed','skipped') ORDER BY updatedAt DESC LIMIT -1 OFFSET 4000)`)
  return 1000 - count
}

// Called only for a newly inserted event, in its writer's transaction. No backlog on (re)subscription.
export function enqueuePush(db: Database, event: AssistantEvent): number {
  const now = Date.now()
  if (!allowed(db, settings(db), event, now)) return 0
  const expires = now + (question(event) ? 15 : 60) * 60_000
  return db.query(`INSERT INTO push_outbox(eventId,subscriptionId,nextAttemptAt,createdAt,updatedAt,expiresAt)
    SELECT ?, id, ?, ?, ?, ? FROM push_subscriptions WHERE active=1
      AND sinceSeq < (SELECT seq FROM assistant_events WHERE id=?) ORDER BY createdAt,id LIMIT ?
    ON CONFLICT(eventId,subscriptionId) DO NOTHING`).run(event.id, now, now, now, expires, event.id, capacity(db)).changes
}

export function enqueueTest(db: Database, id: string) {
  const now = Date.now()
  if (!db.query('SELECT 1 FROM push_subscriptions WHERE active=1 AND id=?').get(id)) {
    fail('NOT_FOUND', 'Активное устройство не найдено')
  }
  if (!db.query('UPDATE push_settings SET nextTestAt=? WHERE id=1 AND nextTestAt<=?').run(now + 60_000, now).changes) {
    fail('CONFLICT', 'Тест доступен раз в минуту')
  }
  if (!capacity(db)) fail('UNAVAILABLE', 'Очередь уведомлений заполнена')
  db.query(`INSERT INTO push_outbox(subscriptionId,nextAttemptAt,createdAt,updatedAt,expiresAt)
    VALUES(?,?,?,?,?)`).run(id, now, now, now, now + 300_000)
  return { queued: true }
}

export function revoke(db: Database, id: string, now: number) {
  db.query(`UPDATE push_subscriptions SET active=0, revokedAt=? WHERE id=? AND active=1`)
    .run(new Date(now).toISOString(), id)
  db.query(`UPDATE push_outbox SET state='skipped',lease=NULL,updatedAt=?
    WHERE subscriptionId=? AND state IN ('queued','sending','retry_wait')`).run(now, id)
}
