import type { Database } from 'bun:sqlite'
import { requestStatuses } from '@blog/shared'
import { initSignals } from './signal'

export function initInbox(db: Database) {
  db.run(`CREATE TABLE assistant_requests (
    id TEXT PRIMARY KEY NOT NULL, clientRequestId TEXT NOT NULL UNIQUE,
    body TEXT NOT NULL CHECK(length(body) BETWEEN 1 AND 10000), actorKind TEXT NOT NULL CHECK(actorKind='owner'),
    threadId TEXT NOT NULL, replyToRequestId TEXT REFERENCES assistant_requests(id), retryOfRequestId TEXT REFERENCES assistant_requests(id),
    related TEXT NOT NULL CHECK(json_type(related)='array'), status TEXT NOT NULL CHECK(status IN ('${requestStatuses.join("','")}')),
    createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, claimedAt TEXT, finishedAt TEXT,
    sequence INTEGER NOT NULL UNIQUE CHECK(sequence>0), revision INTEGER NOT NULL CHECK(revision>=1),
    leaseId TEXT UNIQUE, leaseExpiresAt TEXT, claimedBy TEXT CHECK(claimedBy='producer'), claimKey TEXT UNIQUE,
    attempts INTEGER NOT NULL CHECK(attempts>=0), progressText TEXT, cancellationRequestedAt TEXT,
    responseEventId TEXT UNIQUE REFERENCES assistant_events(id), lastErrorCode TEXT, pushQueuedAt TEXT,
    CHECK(replyToRequestId IS NULL OR retryOfRequestId IS NULL),
    CHECK(id IS NOT replyToRequestId AND id IS NOT retryOfRequestId),
    CHECK((status='in_progress')=(leaseId IS NOT NULL)), CHECK((leaseId IS NULL)=(leaseExpiresAt IS NULL))
  ) STRICT;
  CREATE UNIQUE INDEX inbox_single_claim ON assistant_requests(threadId) WHERE status='in_progress';
  CREATE INDEX inbox_fifo ON assistant_requests(status,sequence);
  CREATE INDEX inbox_history ON assistant_requests(threadId,sequence);
  CREATE INDEX inbox_reply ON assistant_requests(replyToRequestId);
  CREATE INDEX inbox_rate ON assistant_requests(createdAt);
  CREATE TABLE assistant_request_transitions (
    requestId TEXT NOT NULL REFERENCES assistant_requests(id), fromStatus TEXT, toStatus TEXT NOT NULL,
    timestamp TEXT NOT NULL, actorKind TEXT NOT NULL CHECK(actorKind IN ('owner','producer','system')),
    revision INTEGER NOT NULL, safeReason TEXT NOT NULL, PRIMARY KEY(requestId,revision)
  ) STRICT`)
  initSignals(db)
}
