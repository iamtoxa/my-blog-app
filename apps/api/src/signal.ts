import type { Database } from 'bun:sqlite'
import { fail } from './domain'
import { signalConfig } from './signal-transport'
export { startSignalWorker, wakeSignals } from './signal-worker'

type SignalInfo = {
  signalState: 'disabled' | 'pending' | 'sending' | 'accepted' | 'retry' | 'dead' | 'superseded'
  signalAcceptedAt: string | null
  signalErrorCode: string | null
}

// Called inside the assistant migration. Only the channel's first verified numeric repo ID is pinned.
export function initSignals(db: Database): void {
  db.run(`CREATE TABLE IF NOT EXISTS assistant_signals (
      id TEXT PRIMARY KEY NOT NULL, requestId TEXT NOT NULL REFERENCES assistant_requests(id),
      state TEXT NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sending','accepted','retry','dead','superseded')),
      createdAt INTEGER NOT NULL, nextAttemptAt INTEGER NOT NULL, attemptCount INTEGER NOT NULL DEFAULT 0,
      lease TEXT, leaseExpiresAt INTEGER, wakeId TEXT, uncertain INTEGER NOT NULL DEFAULT 0,
      commentId INTEGER, acceptedAt TEXT, safeErrorCode TEXT,
      CHECK((state='sending') = (lease IS NOT NULL)), CHECK((lease IS NULL) = (leaseExpiresAt IS NULL))
    );
    CREATE UNIQUE INDEX IF NOT EXISTS assistant_signal_active ON assistant_signals(requestId)
      WHERE state IN ('pending','retry','sending');
    CREATE INDEX IF NOT EXISTS assistant_signal_ready ON assistant_signals(state,nextAttemptAt);
    CREATE INDEX IF NOT EXISTS assistant_signal_request ON assistant_signals(requestId,createdAt);
    CREATE INDEX IF NOT EXISTS assistant_signal_lease ON assistant_signals(lease) WHERE lease IS NOT NULL;
    CREATE TABLE IF NOT EXISTS assistant_signal_channel (
      id INTEGER PRIMARY KEY CHECK(id=1), repoId INTEGER, lease TEXT, leaseExpiresAt INTEGER NOT NULL DEFAULT 0,
      blockedUntil INTEGER NOT NULL DEFAULT 0, lastAcceptedAt TEXT, degradedReason TEXT
    );
    INSERT OR IGNORE INTO assistant_signal_channel(id) VALUES(1);
    CREATE TABLE IF NOT EXISTS assistant_signal_posts (postedAt INTEGER NOT NULL)`)
}

// Persist even when the channel is disabled; only still-queued requests can wake it later.
export function enqueueSignal(db: Database, requestId: string): void {
  const now = Date.now()
  db.query(`INSERT INTO assistant_signals(id,requestId,createdAt,nextAttemptAt) VALUES(?,?,?,?)
    ON CONFLICT(requestId) WHERE state IN ('pending','retry','sending') DO NOTHING`)
    .run(crypto.randomUUID(), requestId, now, now)
}

export function supersedeSignals(db: Database, requestId: string): void {
  db.query(`UPDATE assistant_signals SET state='superseded',lease=NULL,leaseExpiresAt=NULL,safeErrorCode=NULL
    WHERE requestId=? AND state IN ('pending','retry','sending')`).run(requestId)
}

export function resignal(db: Database, requestId: string): void {
  const now = Date.now()
  if (db.query(`SELECT 1 FROM assistant_signals WHERE requestId=? AND (createdAt>? OR leaseExpiresAt>?) LIMIT 1`)
    .get(requestId, now - 60_000, now)) {
    fail('RATE_LIMITED', 'Повторный сигнал доступен раз в минуту и только после завершения активной отправки')
  }
  supersedeSignals(db, requestId)
  enqueueSignal(db, requestId)
}

export function signalInfo(db: Database, requestId: string): SignalInfo {
  // A later wake can be superseded by a claim; keep the last confirmed acceptance for timing.
  const row = db.query<SignalInfo, [string]>(`SELECT state AS signalState,
    (SELECT max(acceptedAt) FROM assistant_signals WHERE requestId=s.requestId) AS signalAcceptedAt,
    safeErrorCode AS signalErrorCode FROM assistant_signals s WHERE requestId=? ORDER BY createdAt DESC,rowid DESC LIMIT 1`)
    .get(requestId)
  if (!row || (!signalConfig() && ['pending','retry','sending'].includes(row.signalState))) {
    return { signalState: 'disabled', signalAcceptedAt: row?.signalAcceptedAt ?? null, signalErrorCode: null }
  }
  return row
}

export function signalHealth(db: Database) {
  const { lastAcceptedAt, degradedReason } = db.query<{ lastAcceptedAt: string | null; degradedReason: string | null }, []>(
    'SELECT lastAcceptedAt,degradedReason FROM assistant_signal_channel WHERE id=1').get()!
  const signalEnabled = !!signalConfig()
  const invalid = process.env.ASSISTANT_SIGNAL_ENABLED === 'true' && !signalEnabled
  return { signalEnabled, lastAcceptedAt, degradedReason: signalEnabled ? degradedReason : invalid ? 'invalid_config' : null }
}
