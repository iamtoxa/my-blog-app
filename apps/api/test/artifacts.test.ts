import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createHash } from 'node:crypto'
import { artifactFile, artifactMeta, artifacts, initArtifacts } from '../src/artifacts'
import type { Actor } from '../src/domain'
import { openStore, type Store } from '../src/store'

let store: Store
beforeEach(() => {
  store = openStore(':memory:')
  initArtifacts(store.db)
})
afterEach(() => store.close())

const pdf = Buffer.from('%PDF-1.7\n%\xff\x00\x80\n%%EOF\n', 'latin1')
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex')
const file = { fileName: 'Отчёт за неделю.pdf', mimeType: 'application/pdf', sizeBytes: pdf.length, sha256: sha(pdf) } as const
const error = (code: string) => expect.objectContaining({ code })
function run(name: keyof typeof artifacts, input: object, actor: Actor = 'producer') {
  return store.db.transaction(() => artifacts[name].run(store, input, actor)).immediate()
}
function begin(fields: object = {}, actor: Actor = 'producer') {
  return run('begin_assistant_artifact', { ...file, idempotencyKey: 'weekly', ...fields }, actor) as {
    artifactId: string; uploadId: string; maxChunkBytes: number; status: string
  }
}
function put(uploadId: string, index: number, data = pdf, fields: object = {}, actor: Actor = 'producer') {
  return run('upload_assistant_artifact_chunk', {
    uploadId, index, base64: data.toString('base64'), chunkSha256: sha(data), ...fields,
  }, actor)
}
const status = (uploadId: string) => run('get_assistant_artifact_upload', { uploadId })
const complete = (uploadId: string, actor: Actor = 'producer') => run('complete_assistant_artifact', { uploadId }, actor)

test('out-of-order chunks, split PDF signature, retries and ready-only responses', async () => {
  const started = begin({ sha256: file.sha256.toUpperCase() })
  const { artifactId, uploadId } = started
  expect(started).toEqual({ artifactId, uploadId, maxChunkBytes: 24576, status: 'uploading' })
  expect(uploadId).not.toBe(artifactId)
  expect(begin()).toEqual(started)
  for (const fields of [{ fileName: 'other.pdf' }, { sizeBytes: 6 }, { sha256: sha(Buffer.from('other')) }]) {
    expect(() => begin(fields)).toThrow(error('CONFLICT'))
  }
  const last = pdf.subarray(2)
  expect(put(uploadId, 1, last)).toEqual({ index: 1, bytesReceived: last.length, action: 'created' })
  expect(put(uploadId, 1, last)).toEqual({ index: 1, bytesReceived: last.length, action: 'unchanged' })
  expect(() => put(uploadId, 1, Buffer.alloc(last.length))).toThrow(error('CONFLICT'))
  expect(() => put(uploadId, 1, pdf)).toThrow(error('CONFLICT'))
  expect(status(uploadId)).toEqual({ artifactId, status: 'uploading', receivedIndices: [1],
    bytesReceived: last.length, expiresAt: expect.any(String) })
  expect(() => complete(uploadId)).toThrow(error('CONFLICT'))
  expect(() => put(uploadId, 0, pdf)).toThrow(error('CONFLICT'))
  expect(put(uploadId, 0, pdf.subarray(0, 2))).toEqual({ index: 0, bytesReceived: pdf.length, action: 'created' })
  expect(artifactMeta(store.db, artifactId)).toBeNull()
  expect(() => artifactFile(store.db, artifactId, false)).toThrow(error('NOT_FOUND'))
  const meta = { ...file, artifactId, status: 'ready' } as const
  expect(complete(uploadId)).toEqual(meta)
  expect(complete(uploadId)).toEqual(meta)
  expect(begin()).toEqual({ ...started, status: 'ready' })
  expect(put(uploadId, 1, last)).toEqual({ index: 1, bytesReceived: pdf.length, action: 'unchanged' })
  expect(() => put(uploadId, 2)).toThrow(error('CONFLICT'))
  expect(status(uploadId)).toEqual({ artifactId, status: 'ready', receivedIndices: [0, 1], bytesReceived: pdf.length, expiresAt: null })
  expect(artifactMeta(store.db, artifactId, 'producer')).toEqual(meta)
  expect(artifactMeta(store.db, uploadId)).toBeNull()
  const preview = artifactFile(store.db, artifactId, false)
  const download = artifactFile(store.db, artifactId, true)
  expect(preview.headers.get('content-disposition')).toBe(`inline; filename="report.pdf"; filename*=UTF-8''${encodeURIComponent(file.fileName)}`)
  expect(download.headers.get('content-disposition')).toStartWith('attachment;')
  expect(preview.headers.get('content-type')).toBe('application/pdf')
  expect(preview.headers.get('content-length')).toBe(String(pdf.length))
  expect(preview.headers.get('cache-control')).toBe('no-store')
  expect(preview.headers.get('x-content-type-options')).toBe('nosniff')
  const bodies = await Promise.all([preview.arrayBuffer(), download.arrayBuffer()])
  for (const body of bodies) expect(Buffer.from(body)).toEqual(pdf)
})

test('actor comes from the caller; producer cannot resume, finish or link an owner upload', () => {
  const owner = begin({}, 'owner')
  const own = begin()
  expect(own.artifactId).not.toBe(owner.artifactId)
  expect(() => status(owner.uploadId)).toThrow(error('NOT_FOUND'))
  expect(() => put(owner.uploadId, 0)).toThrow(error('NOT_FOUND'))
  put(owner.uploadId, 0, pdf, {}, 'owner')
  expect(() => complete(owner.uploadId)).toThrow(error('NOT_FOUND'))
  const meta = { ...file, artifactId: owner.artifactId, status: 'ready' } as const
  expect(complete(owner.uploadId, 'owner')).toEqual(meta)
  expect(artifactMeta(store.db, owner.artifactId, 'producer')).toBeNull()
  expect(artifactMeta(store.db, owner.artifactId, 'owner')).toEqual(meta)
  expect(artifactMeta(store.db, owner.artifactId)).toEqual(meta)
  put(own.uploadId, 0)
  complete(own.uploadId)
  expect(artifactMeta(store.db, own.artifactId, 'owner')).toEqual({ ...meta, artifactId: own.artifactId })
})

test('strict inputs reject unsafe paths, headers, spoofed fields, sizes and malformed chunks', () => {
  for (const fileName of ['../test.pdf', 'a\\b.pdf', '/tmp/t.pdf', 'C:test.pdf', 'a%2fb.pdf', 'a.pdf\r\nX: y.pdf',
    'a\0.pdf', 'a".pdf', 'a\u202e.pdf', 'nul.pdf', 'a.pdf.exe', '.pdf', 'я'.repeat(126) + '.pdf']) {
    expect(() => begin({ fileName })).toThrow(error('INVALID_ARGUMENT'))
  }
  for (const fields of [{ actorKind: 'owner' }, { url: 'https://example.invalid' }, { idempotencyKey: ' ' },
    { mimeType: 'text/html' }, { sizeBytes: 0 }, { sizeBytes: 5.5 }, { sizeBytes: 10485761 }, { sha256: 'z'.repeat(64) }]) {
    expect(() => begin(fields)).toThrow(error('INVALID_ARGUMENT'))
  }
  const { uploadId } = begin()
  for (const fields of [{ index: -1 }, { index: 1024 }, { index: 0.1 }, { base64: '' }, { base64: 'Zg==' + '\n' },
    { base64: 'Zh==' }, { base64: '====' }, { base64: 'a'.repeat(32769) }, { chunkSha256: 'bad' }, { actorKind: 'owner' }]) {
    expect(() => put(uploadId, 0, pdf, fields)).toThrow(error('INVALID_ARGUMENT'))
  }
  expect(() => put(uploadId, 0, pdf, { chunkSha256: '0'.repeat(64) })).toThrow(error('CONFLICT'))
  expect(status(uploadId)).toMatchObject({ bytesReceived: 0, receivedIndices: [] })
})

test('no publication on gaps, invalid magic, wrong file checksum or outer transaction rollback', () => {
  const bad = Buffer.from('%PDX-1.7')
  for (const [idempotencyKey, data, index, digest, code] of [
    ['gap', pdf, 1, file.sha256, 'CONFLICT'], ['magic', bad, 0, sha(bad), 'INVALID_ARGUMENT'],
    ['checksum', pdf, 0, sha(bad), 'CONFLICT'],
  ] as const) {
    const { uploadId, artifactId } = begin({ idempotencyKey, sizeBytes: data.length, sha256: digest })
    put(uploadId, index, data)
    expect(() => complete(uploadId)).toThrow(error(code))
    expect(artifactMeta(store.db, artifactId)).toBeNull()
    expect(status(uploadId)).toMatchObject({ status: 'uploading' })
  }
  const { artifactId, uploadId } = begin()
  put(uploadId, 0)
  expect(() => store.db.transaction(() => {
    artifacts.complete_assistant_artifact.run(store, { uploadId }, 'producer')
    expect(artifactMeta(store.db, artifactId)).not.toBeNull()
    throw new Error('rollback')
  }).immediate()).toThrow('rollback')
  expect(artifactMeta(store.db, artifactId)).toBeNull()
  expect(complete(uploadId)).toMatchObject({ status: 'ready' })
})

test('expiry rejects late access, reclaims BLOBs and keys, never deletes ready files', async () => {
  const ready = begin({ idempotencyKey: 'ready' })
  put(ready.uploadId, 0)
  complete(ready.uploadId)
  const expired = begin()
  put(expired.uploadId, 0)
  store.db.query('UPDATE assistant_artifacts SET expiresAt = ? WHERE uploadId = ?').run(new Date(0).toISOString(), expired.uploadId)
  expect(() => status(expired.uploadId)).toThrow(error('NOT_FOUND'))
  expect(() => complete(expired.uploadId)).toThrow(error('NOT_FOUND'))
  expect(() => put(expired.uploadId, 0)).toThrow(error('NOT_FOUND'))
  expect(begin().uploadId).not.toBe(expired.uploadId)
  initArtifacts(store.db)
  expect(store.db.query('SELECT artifactId, typeof(data) AS type FROM assistant_artifact_chunks').all())
    .toEqual([{ artifactId: ready.artifactId, type: 'blob' }])
  const restored = Database.deserialize(store.db.serialize())
  try {
    initArtifacts(restored)
    expect(restored.query('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
    expect(restored.query('PRAGMA foreign_key_check').all()).toEqual([])
    expect(sha(new Uint8Array(await artifactFile(restored, ready.artifactId, true).arrayBuffer()))).toBe(file.sha256)
  } finally { restored.close() }
})

test('reservation and hourly creation limits apply to new requests, not retries', () => {
  const pending = Array.from({ length: 8 }, (_, i) => begin({ idempotencyKey: String(i) }))
  expect(() => begin()).toThrow(error('UNAVAILABLE'))
  expect(begin({ idempotencyKey: '0' })).toEqual(pending[0]!)
  for (let i = 0; i < 20; i++) {
    const { uploadId } = begin({ idempotencyKey: String(i) })
    put(uploadId, 0)
    complete(uploadId)
  }
  expect(() => begin()).toThrow(error('UNAVAILABLE'))
  expect(begin({ idempotencyKey: '0' }).status).toBe('ready')
  for (let i = 0; i < 3; i++) begin({ idempotencyKey: String(i), sizeBytes: 10485760 }, 'owner')
  expect(() => begin({ sizeBytes: 10485760 }, 'owner')).toThrow(error('UNAVAILABLE'))
})

test('10 MiB boundary: verify and serve incrementally, even with an interrupted reader', async () => {
  const sizeBytes = 10 * 1024 * 1024
  const full = Buffer.alloc(24576, 0xff)
  const first = Buffer.from(full)
  first.set(pdf)
  function* parts() {
    yield first
    for (let offset = full.length; offset < sizeBytes; offset += full.length) yield full.subarray(0, sizeBytes - offset)
  }
  const hash = createHash('sha256')
  for (const part of parts()) hash.update(part)
  const sha256 = hash.digest('hex')
  const { uploadId, artifactId } = begin({ sizeBytes, sha256 })
  let index = 0
  for (const part of parts()) put(uploadId, index++, part)
  expect(complete(uploadId)).toMatchObject({ artifactId, sha256, sizeBytes })
  const reader = artifactFile(store.db, artifactId, false).body!.getReader()
  expect((await reader.read()).value?.length).toBe(first.length)
  await reader.cancel()
  const received = createHash('sha256')
  let count = 0
  for await (const part of artifactFile(store.db, artifactId, true).body!) {
    expect(part.length).toBeLessThanOrEqual(full.length)
    received.update(part)
    count++
  }
  expect(count).toBe(index)
  expect(received.digest('hex')).toBe(sha256)
})
