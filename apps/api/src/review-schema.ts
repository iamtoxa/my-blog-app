import type { Database } from 'bun:sqlite'

export const reviewPriority = `CASE priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'low' THEN 3 ELSE 2 END`
export const reviewIdea = `archivedAt IS NULL AND date IS NULL AND time IS NULL AND status = 'draft' AND publishedAt IS NULL
  AND (productionStage IS NULL OR productionStage = 'idea')`
export const reviewDecision = {
  new: "(decision IS NULL OR decision IN ('new', 'develop'))",
  deferred: "decision = 'deferred'",
}

export function initReview(db: Database) {
  db.run(`CREATE TABLE item_reviews (
    id TEXT PRIMARY KEY, itemId TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
    actorKind TEXT NOT NULL CHECK(actorKind = 'owner'), action TEXT NOT NULL CHECK(action IN ('reject','approve','defer','work')),
    idempotencyKey TEXT NOT NULL UNIQUE, createdAt TEXT NOT NULL,
    beforeValues TEXT NOT NULL CHECK(json_type(beforeValues) = 'object'),
    afterValues TEXT NOT NULL CHECK(json_type(afterValues) = 'object'),
    beforeRevision INTEGER NOT NULL, afterRevision INTEGER NOT NULL CHECK(afterRevision = beforeRevision + 1),
    commentId TEXT UNIQUE REFERENCES item_comments(id),
    undoneAt TEXT, undoKey TEXT UNIQUE, undoRevision INTEGER, noteId TEXT REFERENCES item_comments(id),
    UNIQUE(itemId, afterRevision),
    CHECK((undoneAt IS NULL) = (undoKey IS NULL) AND (undoneAt IS NULL) = (undoRevision IS NULL)),
    CHECK(undoRevision = afterRevision + 1),
    CHECK((noteId IS NOT NULL) = (undoneAt IS NOT NULL AND commentId IS NOT NULL))
  ) STRICT;
  CREATE INDEX items_review_queue ON items(${reviewPriority}, createdAt, id, decision) WHERE ${reviewIdea}`)
}
