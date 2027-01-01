import type { Database } from 'bun:sqlite'
import { importMedia } from './analytics-import'
import { initSnapshots, listAccount, listPublication, saveAccount, savePublication } from './analytics-snapshots'
import { listDue, publishedTime } from './analytics-due'
import { summary } from './analytics-summary'

export function initAnalytics(db: Database) {
  db.transaction(() => {
    db.run(`CREATE UNIQUE INDEX IF NOT EXISTS items_external_id ON items(externalPlatform, externalAccountId, externalMediaId)
        WHERE externalPlatform IS NOT NULL AND externalAccountId IS NOT NULL AND externalMediaId IS NOT NULL;
      CREATE INDEX IF NOT EXISTS items_permalink ON items(permalink) WHERE permalink IS NOT NULL;
      CREATE INDEX IF NOT EXISTS items_legacy_instagram ON items(id) WHERE channel = 'instagram' AND status = 'published'
        AND (externalMediaId IS NULL OR externalAccountId IS NULL OR externalPlatform IS NULL);
      CREATE INDEX IF NOT EXISTS items_legacy_date ON items(coalesce(externalPlatform, channel), date)
        WHERE status = 'published' AND archivedAt IS NULL AND publishedAt IS NULL;
      CREATE INDEX IF NOT EXISTS items_published_time ON items(${publishedTime}, id)
        WHERE status = 'published' AND archivedAt IS NULL AND publishedAt IS NOT NULL;
      CREATE INDEX IF NOT EXISTS items_published_account ON items(coalesce(externalPlatform, channel), externalAccountId, ${publishedTime}, id)
        WHERE status = 'published' AND archivedAt IS NULL AND publishedAt IS NOT NULL`)
    initSnapshots(db)
  }).immediate()
}

export const analytics = {
  upsert_published_media: importMedia,
  upsert_publication_snapshot: savePublication,
  list_publication_snapshots: listPublication,
  upsert_account_snapshot: saveAccount,
  list_account_snapshots: listAccount,
  list_due_checkpoints: listDue,
  get_analytics_summary: summary,
}
