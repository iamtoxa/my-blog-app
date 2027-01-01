import type { Database } from 'bun:sqlite'
import type { ArtifactMeta } from '@blog/shared'
import { z } from 'zod'
import { fail, operation, type Actor } from './domain'
import { id } from './validation'

const maxFileBytes = 10 * 1024 * 1024
const maxChunkBytes = 24 * 1024
const maxChunks = 1024
const hour = 3600000
const magic = Buffer.from('%PDF-')
const checksum = z.string().regex(/^[0-9a-fA-F]{64}$/).toLowerCase()
const byUpload = z.strictObject({ uploadId: id })
const begin = z.strictObject({
  fileName: z.string().max(255).refine(name => Buffer.byteLength(name) <= 255 &&
    /^[\p{L}\p{N}][\p{L}\p{M}\p{N} _.,()+-]*\.pdf$/iu.test(name) && !name.includes('..') &&
    !/^(con|prn|aux|nul|com[0-9¹²³]|lpt[0-9¹²³]) *\./i.test(name)),
  mimeType: z.literal('application/pdf'), sizeBytes: z.int().min(magic.length).max(maxFileBytes), sha256: checksum,
  idempotencyKey: z.string().trim().min(1).max(255).regex(/^[^\x00-\x1f\x7f]+$/),
})
const chunk = byUpload.extend({
  index: z.int().min(0).lt(maxChunks), base64: z.string().min(4).max(32768), chunkSha256: checksum,
})

// The artifact UUID is also the private storage key. Only the migration owns user_version.
export function initArtifacts(db: Database) {
  db.run(`CREATE TABLE IF NOT EXISTS assistant_artifacts (
      id TEXT PRIMARY KEY NOT NULL, uploadId TEXT NOT NULL UNIQUE,
      actorKind TEXT NOT NULL CHECK (actorKind IN ('owner','producer','system')),
      idempotencyKey TEXT NOT NULL, createdAt TEXT NOT NULL, expiresAt TEXT,
      fileName TEXT NOT NULL, mimeType TEXT NOT NULL CHECK (mimeType = 'application/pdf'),
      sizeBytes INTEGER NOT NULL CHECK (sizeBytes BETWEEN ${magic.length} AND ${maxFileBytes}),
      sha256 TEXT NOT NULL CHECK (length(sha256) = 64),
      bytesReceived INTEGER NOT NULL DEFAULT 0 CHECK (bytesReceived BETWEEN 0 AND sizeBytes),
      status TEXT NOT NULL DEFAULT 'uploading',
      CHECK ((status = 'uploading' AND expiresAt IS NOT NULL) OR
        (status = 'ready' AND bytesReceived = sizeBytes AND expiresAt IS NULL)),
      UNIQUE (actorKind, idempotencyKey)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS artifact_expiry ON assistant_artifacts(expiresAt) WHERE status = 'uploading';
    CREATE INDEX IF NOT EXISTS artifact_creation ON assistant_artifacts(actorKind, createdAt);
    CREATE TABLE IF NOT EXISTS assistant_artifact_chunks (
      artifactId TEXT NOT NULL REFERENCES assistant_artifacts(id) ON DELETE CASCADE,
      idx INTEGER NOT NULL CHECK (idx >= 0 AND idx < ${maxChunks}),
      data BLOB NOT NULL CHECK (length(data) BETWEEN 1 AND ${maxChunkBytes}),
      PRIMARY KEY (artifactId, idx)
    ) STRICT, WITHOUT ROWID`)
  cleanup(db, new Date().toISOString())
}

export function cleanup(db: Database, now: string) {
  db.query("DELETE FROM assistant_artifacts WHERE status = 'uploading' AND expiresAt <= ?").run(now)
}

type Upload = Omit<ArtifactMeta, 'status'> & {
  uploadId: string; status: 'uploading' | 'ready'; bytesReceived: number; expiresAt: string | null
}
const fields = 'id AS artifactId, fileName, mimeType, sizeBytes, sha256, status'
const uploadFields = `${fields}, uploadId, bytesReceived, expiresAt`

export function artifactMeta(db: Database, id: string, actor: Actor = 'owner'): ArtifactMeta | null {
  return db.query<ArtifactMeta, [string, Actor, Actor]>(`SELECT ${fields} FROM assistant_artifacts
    WHERE id = ? AND status = 'ready' AND (? = 'owner' OR actorKind = ?)`).get(id, actor, actor)
}

function upload(db: Database, uploadId: string, actor: Actor) {
  const row = db.query<Upload, [string, string, string]>(`SELECT ${uploadFields}
    FROM assistant_artifacts WHERE uploadId = ? AND actorKind = ? AND (expiresAt IS NULL OR expiresAt > ?)`)
    .get(uploadId, actor, new Date().toISOString())
  if (!row) fail('NOT_FOUND', 'Загрузка не найдена или истекла')
  return row
}

function start(db: Database, input: z.output<typeof begin>, actor: Actor) {
  const now = Date.now()
  const createdAt = new Date(now).toISOString()
  cleanup(db, createdAt)
  const { fileName, mimeType, sizeBytes, sha256, idempotencyKey } = input
  // Keep the retry key on the reservation itself so expiry cannot leave a stale uploadId in request_keys.
  const previous = db.query<Upload, [string, string]>(`SELECT ${uploadFields} FROM assistant_artifacts
    WHERE actorKind = ? AND idempotencyKey = ?`).get(actor, idempotencyKey)
  if (previous) {
    if (previous.fileName !== fileName || previous.sizeBytes !== sizeBytes || previous.sha256 !== sha256) {
      fail('CONFLICT', 'Ключ повтора уже использован для другого файла')
    }
    return { artifactId: previous.artifactId, uploadId: previous.uploadId, maxChunkBytes, status: previous.status }
  }
  const recent = db.query<{ count: number }, [string, string]>(`SELECT count(*) AS count FROM assistant_artifacts
    WHERE actorKind = ? AND createdAt > ?`).get(actor, new Date(now - hour).toISOString())!
  const pending = db.query<{ count: number; bytes: number }, [string]>(`SELECT count(*) AS count, coalesce(sum(sizeBytes),0) AS bytes
    FROM assistant_artifacts WHERE actorKind = ? AND status = 'uploading'`).get(actor)!
  const total = db.query<{ bytes: number }, []>('SELECT coalesce(sum(sizeBytes),0) AS bytes FROM assistant_artifacts').get()!
  if (recent.count >= 20 || pending.count >= 8 || pending.bytes + sizeBytes > 32 * 1024 * 1024 ||
    total.bytes + sizeBytes > 512 * 1024 * 1024) fail('UNAVAILABLE', 'Исчерпан лимит загрузки PDF')

  const artifactId = crypto.randomUUID()
  const uploadId = crypto.randomUUID()
  db.query(`INSERT INTO assistant_artifacts
    (id, uploadId, actorKind, idempotencyKey, createdAt, expiresAt, fileName, mimeType, sizeBytes, sha256)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(artifactId, uploadId, actor, idempotencyKey, createdAt,
      new Date(now + 24 * hour).toISOString(), fileName, mimeType, sizeBytes, sha256)
  return { artifactId, uploadId, maxChunkBytes, status: 'uploading' }
}

function readChunk(db: Database, artifactId: string, index: number) {
  return db.query<{ data: Uint8Array }, [string, number]>(
    'SELECT data FROM assistant_artifact_chunks WHERE artifactId = ? AND idx = ?').get(artifactId, index)?.data
}

function put(db: Database, input: z.output<typeof chunk>, actor: Actor) {
  const { uploadId, index, base64, chunkSha256 } = input
  const { artifactId, bytesReceived, sizeBytes, status } = upload(db, uploadId, actor)
  const data = Buffer.from(base64, 'base64')
  // Buffer's decoder alone accepts whitespace, URL-safe variants and noncanonical padding.
  if (!data.length || data.length > maxChunkBytes || data.toString('base64') !== base64) {
    fail('INVALID_ARGUMENT', 'Некорректный base64')
  }
  if (Bun.CryptoHasher.hash('sha256', data, 'hex') !== chunkSha256) fail('CONFLICT', 'Не совпадает SHA-256 части')
  const previous = readChunk(db, artifactId, index)
  if (previous) {
    if (!data.equals(previous)) fail('CONFLICT', 'Часть уже загружена с другими данными')
    return { index, bytesReceived, action: 'unchanged' }
  }
  if (status === 'ready' || bytesReceived + data.length > sizeBytes) fail('CONFLICT', 'Превышен размер файла')
  db.query('INSERT INTO assistant_artifact_chunks (artifactId, idx, data) VALUES (?, ?, ?)').run(artifactId, index, data)
  db.query('UPDATE assistant_artifacts SET bytesReceived = bytesReceived + ? WHERE id = ?').run(data.length, artifactId)
  return { index, bytesReceived: bytesReceived + data.length, action: 'created' }
}

function complete(db: Database, row: Upload) {
  if (row.status === 'ready') return artifactMeta(db, row.artifactId)!
  if (row.bytesReceived !== row.sizeBytes) fail('CONFLICT', 'Файл загружен не полностью')
  const hash = new Bun.CryptoHasher('sha256')
  const header = Buffer.alloc(magic.length)
  let index = 0
  let bytes = 0
  const chunks = db.query<{ idx: number; data: Uint8Array }, [string]>(
    'SELECT idx, data FROM assistant_artifact_chunks WHERE artifactId = ? ORDER BY idx')
  for (const { idx, data } of chunks.iterate(row.artifactId)) {
    if (idx !== index++) fail('CONFLICT', 'Пропущена часть файла')
    if (bytes < header.length) header.set(data.subarray(0, header.length - bytes), bytes)
    hash.update(data)
    bytes += data.length
  }
  if (bytes !== row.sizeBytes || hash.digest('hex') !== row.sha256) fail('CONFLICT', 'Не совпадает размер или SHA-256 файла')
  if (!header.equals(magic)) fail('INVALID_ARGUMENT', 'Нет сигнатуры PDF')
  db.query("UPDATE assistant_artifacts SET status = 'ready', expiresAt = NULL WHERE id = ?").run(row.artifactId)
  return artifactMeta(db, row.artifactId)!
}

// As with other mutations, the registry holds BEGIN IMMEDIATE across validation and publication.
export const artifacts = {
  begin_assistant_artifact: operation('Начать загрузку PDF до 10 МиБ на 24 часа. Повторите с тем же ключом.', begin,
    ({ db }, input, actor) => start(db, input, actor)),
  upload_assistant_artifact_chunk: operation('Загрузить часть PDF (до 24 КиБ, индексы 0–1023, без пропусков к завершению).', chunk,
    ({ db }, input, actor) => put(db, input, actor)),
  get_assistant_artifact_upload: operation('Проверить состояние загрузки и индексы принятых частей.', byUpload,
    ({ db }, { uploadId }, actor) => {
      const { artifactId, status, bytesReceived, expiresAt } = upload(db, uploadId, actor)
      const indices = db.query<{ idx: number }, [string]>(
        'SELECT idx FROM assistant_artifact_chunks WHERE artifactId = ? ORDER BY idx').all(artifactId)
      return { artifactId, status, receivedIndices: indices.map(row => row.idx), bytesReceived, expiresAt }
    }),
  complete_assistant_artifact: operation('Проверить размер, сигнатуру и SHA-256 PDF и завершить загрузку.', byUpload,
    ({ db }, { uploadId }, actor) => complete(db, upload(db, uploadId, actor))),
}

// The route checks the owner session. Ready chunks are immutable: one indexed read per pull
// avoids retaining a SQLite cursor across slow, cancelled or concurrent responses.
export function artifactFile(db: Database, id: string, download: boolean): Response {
  const meta = artifactMeta(db, id)
  if (!meta) fail('NOT_FOUND', 'PDF не найден')
  const fallback = /^[\x20-\x7e]+$/.test(meta.fileName) ? meta.fileName : 'report.pdf'
  const name = encodeURIComponent(meta.fileName).replace(/[()]/g, c => c === '(' ? '%28' : '%29')
  let index = 0
  let remaining = meta.sizeBytes
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      const data = readChunk(db, id, index++)
      if (!data || data.length > remaining) fail('UNAVAILABLE', 'PDF недоступен')
      controller.enqueue(data)
      remaining -= data.length
      if (!remaining) controller.close()
    },
  })
  return new Response(stream, { headers: {
    'Content-Type': meta.mimeType, 'Content-Length': String(meta.sizeBytes),
    'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${fallback}"; filename*=UTF-8''${name}`,
    'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff',
  } })
}
