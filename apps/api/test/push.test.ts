import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { generateVAPIDKeys } from 'web-push'
import type { AssistantEvent, PushDevice } from '@blog/shared'
import type { Store } from '../src/store'
import { enqueuePush, initPush, pushRest, startPushWorker } from '../src/push'
import { allowed, defaults } from '../src/push-policy'
import { runPushOnce } from '../src/push-worker'
import { sendPush, trustedEndpoint, type Transport } from '../src/push-transport'

const credentials = { ...generateVAPIDKeys(), subject: 'mailto:push@example.org' }
const user = createECDH('prime256v1')
const keys = { p256dh: user.generateKeys().toString('base64url'), auth: randomBytes(16).toString('base64url') }
const endpoint = 'https://fcm.googleapis.com/fcm/send/mock-device'
const registration = { endpoint, keys, label: 'Телефон' }
const env = { VAPID_SUBJECT: credentials.subject, VAPID_PUBLIC_KEY: credentials.publicKey, VAPID_PRIVATE_KEY: credentials.privateKey }
const original = Object.keys(env).map(key => [key, process.env[key]] as const)
const devices = 'push/subscriptions'
const prefs = 'notification-settings'
let db: Database
let now: number
let sent: { url: string; options: BunFetchRequestInit }[]
let io: Transport

function open(path = ':memory:') {
  db = new Database(path, { strict: true, create: true })
  db.run(`PRAGMA foreign_keys=ON;
    CREATE TABLE IF NOT EXISTS blog_settings(id INTEGER PRIMARY KEY, timezone TEXT);
    INSERT OR IGNORE INTO blog_settings VALUES(1,'Europe/Moscow');
    CREATE TABLE IF NOT EXISTS assistant_events(seq INTEGER PRIMARY KEY, id TEXT UNIQUE, category TEXT,
      status TEXT, severity TEXT, operationId TEXT, pushPolicy TEXT, summary TEXT, readAt TEXT, title TEXT, body TEXT)`)
  initPush(db)
}

beforeEach(() => {
  Object.assign(process.env, env)
  open()
  sent = []
  now = Date.now() + 1000
  io = {
    resolve: async () => ['8.8.8.8'],
    post: async (url, options) => { sent.push({ url, options }); return new Response(null, { status: 201 }) },
  }
})
afterEach(() => {
  for (const [key, value] of original) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  db.close()
})

async function api(path: string, method = 'GET', body?: unknown, status = 200) {
  const request = new Request(`https://example.org/api/v2/assistant/${path}`, { method,
    body: body === undefined ? undefined : JSON.stringify(body), headers: { 'content-type': 'application/json' } })
  const response = await pushRest(request, { db } as Store)
  expect(response.status).toBe(status)
  expect(response.headers.get('cache-control')).toBe('no-store')
  const text = await response.text()
  for (const secret of [endpoint, keys.p256dh, keys.auth, credentials.privateKey]) expect(text.includes(secret)).toBe(false)
  return JSON.parse(text)
}
async function register(suffix = ''): Promise<PushDevice> {
  return (await api(devices, 'POST', { ...registration, endpoint: endpoint + suffix })).device
}
function event(changes: Partial<AssistantEvent> = {}): AssistantEvent {
  return { id: crypto.randomUUID(), category: 'sync', status: 'completed', severity: 'success',
    title: 'Private title', body: 'Private body', createdAt: new Date().toISOString(), occurredAt: new Date().toISOString(),
    actorKind: 'producer', operationId: 'sync:mock', readAt: null, pushPolicy: 'default', related: [],
    summary: { publishedFound: 3 }, ...changes }
}
function insert(e = event()) {
  return db.transaction(() => {
    db.query(`INSERT INTO assistant_events(id,category,status,severity,operationId,pushPolicy,summary,readAt,title,body)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(e.id,e.category,e.status,e.severity,e.operationId,e.pushPolicy,
        JSON.stringify(e.summary),e.readAt,e.title,e.body)
    return enqueuePush(db, e)
  })()
}
function job() {
  return db.query<{ state: string; attempts: number; lastError: string | null; nextAttemptAt: number }, []>(
    'SELECT state,attempts,lastError,nextAttemptAt FROM push_outbox ORDER BY id LIMIT 1').get()!
}
function run() { return runPushOnce(db, credentials, io, () => now) }

// Independently receive one RFC 8291 aes128gcm record with the mock browser's private key.
function payload(index = 0) {
  const record = Buffer.from(sent[index].options.body as Uint8Array)
  const salt = record.subarray(0, 16)
  const serverKey = record.subarray(21, 21 + record[20])
  const info = Buffer.concat([Buffer.from('WebPush: info\0'), user.getPublicKey(), serverKey])
  const ikm = Buffer.from(hkdfSync('sha256', user.computeSecret(serverKey), Buffer.from(keys.auth, 'base64url'), info, 32))
  const derive = (name: string, length: number) => Buffer.from(hkdfSync('sha256', ikm, salt, `Content-Encoding: ${name}\0`, length))
  const decipher = createDecipheriv('aes-128-gcm', derive('aes128gcm', 16), derive('nonce', 12))
  decipher.setAuthTag(record.subarray(-16))
  const plain = Buffer.concat([decipher.update(record.subarray(21 + record[20], -16)), decipher.final()])
  expect(plain.at(-1)).toBe(2)
  return JSON.parse(plain.subarray(0, -1).toString())
}

test('configuration fails closed and exposes only the public key', async () => {
  expect(await api('push/config')).toEqual({ enabled: true, publicKey: credentials.publicKey })
  process.env.VAPID_PRIVATE_KEY = generateVAPIDKeys().privateKey
  expect(await api('push/config')).toEqual({ enabled: false, publicKey: null })
  delete process.env.VAPID_PRIVATE_KEY
  expect((await api(devices, 'POST', registration, 503)).code).toBe('UNAVAILABLE')
  startPushWorker(db)()
  expect(insert()).toBe(0)
})

test('settings merge category flags, validate quiet pairs, and survive repeated initialization', async () => {
  expect((await api(prefs)).settings).toEqual(defaults)
  const changes = { categories: { sync: false }, detailed: true, quietStart: '23:00', quietEnd: '06:00' }
  const { settings } = await api(prefs, 'PATCH', changes)
  expect(settings.categories.idea).toBe(true)
  expect(settings.categories.sync).toBe(false)
  initPush(db)
  expect((await api(prefs)).settings).toEqual(settings)
  for (const bad of [{ enabled: 1 }, { categories: { other: false } }, { quietStart: null }, { unknown: true },
    { quietEnd: '24:00' }, { quietEnd: '23:00' }, { detailed: 'x'.repeat(8192) }]) {
    expect((await api(prefs, 'PATCH', bad, 400)).code).toBe('INVALID_ARGUMENT')
  }
  expect((await api(prefs)).settings).toEqual(settings)
})

test('blog-local quiet hours and only explicit urgent error/question bypass; stage and category switches', () => {
  const quiet = { ...defaults, quietStart: '22:00', quietEnd: '07:00' }
  const night = Date.parse('2027-01-01T19:00:00Z')
  const urgent = event({ severity: 'urgent', status: 'needs_action' })
  expect(allowed(db, quiet, urgent, night)).toBe(false)
  expect(allowed(db, quiet, urgent, Date.parse('2027-01-02T04:00:00Z'))).toBe(true)
  const bypass = { ...quiet, urgentBypass: true }
  expect(allowed(db, bypass, urgent, night)).toBe(true)
  expect(allowed(db, bypass, event({ severity: 'urgent', status: 'failed' }), night)).toBe(true)
  expect(allowed(db, bypass, event({ severity: 'urgent' }), night)).toBe(false)
  expect(allowed(db, { ...bypass, questions: false }, urgent, night)).toBe(false)
  expect(allowed(db, defaults, event({ status: 'started' }), night)).toBe(true)
  expect(allowed(db, defaults, event({ status: 'started', operationId: null }), night)).toBe(false)
  expect(allowed(db, defaults, event({ status: 'progress' }), night)).toBe(false)
  expect(allowed(db, { ...defaults, errors: false }, event({ status: 'partial' }), night)).toBe(false)
  expect(allowed(db, { ...defaults, completed: false }, event(), night)).toBe(false)
})

test('endpoint/key validation, unique registration, rename, revoke and reconnect without backlog', async () => {
  for (const bad of ['http://fcm.googleapis.com/fcm/send/mock', 'https://localhost/a', 'https://127.1/a',
    'https://[::1]/a', 'https://fcm.googleapis.com.evil.example/fcm/send/mock', endpoint + '#x', endpoint + '/..',
    'https://user@web.push.apple.com/a', 'https://web.push.apple.com:444/a', 'https://fcm.googleapis.com/other']) {
    await api(devices, 'POST', { ...registration, endpoint: bad }, 400)
  }
  for (const bad of [{ auth: 'bad' }, { p256dh: 'A'.repeat(87) }]) {
    await api(devices, 'POST', { ...registration, keys: { ...keys, ...bad } }, 400)
  }
  const first = await register()
  expect(await register()).toEqual(first)
  expect((await api(devices)).devices).toEqual([first])
  const path = `${devices}/${first.id}`
  expect((await api(path, 'PATCH', { label: '  Дома  ' })).device.label).toBe('Дома')
  await api(path, 'PATCH', { active: true }, 400)
  expect(insert()).toBe(1)
  expect((await api(path, 'DELETE')).device.active).toBe(false)
  expect(job().state).toBe('skipped')
  await api('push/test', 'POST', { id: first.id }, 404)
  expect(insert()).toBe(0)
  expect((await register()).id).toBe(first.id)
  expect(await run()).toBe(false)
})

test('device limit never evicts an active subscription; a revoked slot can be reused', async () => {
  const first = await register()
  for (let i = 1; i < 32; i++) await register(`-${i}`)
  const extra = { ...registration, endpoint: endpoint + '-extra' }
  await api(devices, 'POST', extra, 409)
  await api(`${devices}/${first.id}`, 'DELETE')
  await api(devices, 'POST', extra)
  expect((await api(devices)).devices).toHaveLength(32)
  expect(insert()).toBe(32)
})

test('queue cap preserves event creation, rejects tests and trims only finished history', async () => {
  const { id } = await register()
  db.query(`WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<5000)
    INSERT INTO push_outbox(subscriptionId,state,nextAttemptAt,createdAt,updatedAt,expiresAt)
    SELECT ?,CASE WHEN i<=4000 THEN 'accepted' ELSE 'queued' END,0,0,i,? FROM n`).run(id, now + 60_000)
  expect(insert()).toBe(0)
  await api('push/test', 'POST', { id }, 503)
  db.run("UPDATE push_outbox SET state='accepted' WHERE id=4001")
  expect(insert()).toBe(1)
  expect(db.query('SELECT count(*) AS total FROM push_outbox').get()).toEqual({ total: 5000 })
  expect(db.query('SELECT count(*) AS total FROM assistant_events').get()).toEqual({ total: 2 })
  expect(db.query('SELECT 1 FROM push_outbox WHERE id=1').get()).toBeNull()
})

test('atomic fanout, no historical push, no duplicate, no silent or disabled enqueue', async () => {
  const prior = event()
  expect(insert(prior)).toBe(0)
  await register()
  await register('-2')
  expect(enqueuePush(db, prior)).toBe(0)
  expect(insert(event({ pushPolicy: 'silent' }))).toBe(0)
  expect(() => db.transaction(() => { insert(); throw new Error('rollback') })()).toThrow('rollback')
  expect(job()).toBeNull()
  const current = event()
  expect(insert(current)).toBe(2)
  expect(enqueuePush(db, current)).toBe(0)
  await api(prefs, 'PATCH', { enabled: false })
  io.resolve = async () => { throw new Error('DNS unavailable') }
  expect(insert()).toBe(0)
  await run()
  expect(job().state).toBe('skipped')
  expect(sent).toHaveLength(0)
})

test('encrypted VAPID request uses pinned IP, original SNI, no redirect, live unread badge and stable topic', async () => {
  const device = await register()
  const e = event({ category: 'question', status: 'needs_action' })
  insert(e)
  insert(event({ pushPolicy: 'silent' }))
  await run()
  expect(sent).toHaveLength(1)
  const { url, options } = sent[0]
  expect(url).toBe('https://8.8.8.8/fcm/send/mock-device')
  expect(options.tls).toMatchObject({ serverName: 'fcm.googleapis.com', rejectUnauthorized: true })
  expect(options.proxy).toBe(false)
  expect(options.redirect).toBe('manual')
  const headers = new Headers(options.headers)
  expect(headers.get('host')).toBe('fcm.googleapis.com')
  expect(headers.get('content-encoding')).toBe('aes128gcm')
  expect(headers.get('authorization')?.startsWith('vapid t=')).toBe(true)
  expect(headers.get('topic')).toBe(e.id.replaceAll('-', ''))
  expect(Number(headers.get('ttl'))).toBeLessThanOrEqual(900)
  expect(payload()).toEqual({ eventId: e.id, category: 'question', badge: 2, title: 'Перо', body: 'Нужен ваш ответ' })
  expect(job().state).toBe('accepted')
  expect((await api(devices)).devices[0]).toEqual({ ...device, lastAcceptedAt: new Date(now).toISOString() })
  insert()
  await api(prefs, 'PATCH', { detailed: true })
  expect(await run()).toBe(false)
  now += 1000
  await run()
  expect(payload(1).body).toContain('Найдено: 3')
  expect(JSON.stringify(payload(1))).not.toContain('Private')
})

test('test goes only to selected active device, is rate limited and creates no event', async () => {
  await register()
  const { id } = await register('-2')
  expect(await api('push/test', 'POST', { id })).toEqual({ queued: true })
  await api('push/test', 'POST', { id }, 409)
  await run()
  expect(sent[0].url.endsWith('mock-device-2')).toBe(true)
  expect(payload()).toMatchObject({ eventId: null, badge: 0 })
  expect(db.query('SELECT id FROM assistant_events').get()).toBeNull()
})

test('reject mixed/non-public DNS, revalidate stored endpoints, never follow redirects', async () => {
  expect(trustedEndpoint('https://web.push.apple.com/mock')).toBe(true)
  expect(trustedEndpoint('https://updates.push.services.mozilla.com/wpush/v2/mock')).toBe(true)
  for (const ip of ['127.0.0.1', '10.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.0.1', '100.64.0.1',
    '0.0.0.0', '::ffff:127.0.0.1', '::1', '224.0.0.1', 'not-an-ip']) {
    const result = await sendPush({ ...io, resolve: async () => ['8.8.8.8', ip] }, registration, credentials,
      () => ({ ttl: 30, payload: {} }))
    expect(result).toBe('blocked')
  }
  expect(await sendPush(io, { ...registration, endpoint: 'https://example.org/' }, credentials, () => null)).toBe('blocked')
  expect(sent).toHaveLength(0)
  await register()
  insert()
  let requests = 0
  io.post = async () => { requests++; return Response.redirect('https://example.org/', 307) }
  await run()
  expect(requests).toBe(1)
  expect(job()).toMatchObject({ state: 'permanent_failed', lastError: 'http_307' })
})

test('recheck category after DNS and before sending', async () => {
  await register()
  insert()
  io.resolve = async () => {
    await api(prefs, 'PATCH', { categories: { sync: false } })
    return ['8.8.8.8']
  }
  await run()
  expect(sent).toHaveLength(0)
  expect(job().state).toBe('skipped')
  expect(insert()).toBe(0)
})

for (const status of [404, 410]) test(`HTTP ${status} revokes and skips other deliveries`, async () => {
  await register()
  insert()
  insert()
  io.post = async () => new Response(null, { status })
  await run()
  expect(job().state).toBe('permanent_failed')
  expect((await api(devices)).devices[0].active).toBe(false)
  expect(db.query('SELECT state FROM push_outbox ORDER BY id DESC LIMIT 1').get()).toEqual({ state: 'skipped' })
})

test('bounded backoff for 429, 5xx and network errors, no raw error persisted', async () => {
  await register()
  insert()
  for (const [i, status] of [429, 500, 0, 503, 408].entries()) {
    io.post = async () => {
      if (!status) throw new Error(endpoint)
      return new Response(null, { status })
    }
    await run()
    const row = job()
    expect(row.attempts).toBe(i + 1)
    expect(row.lastError).toBe(status ? `http_${status}` : 'network')
    if (i === 4) break
    expect(row.state).toBe('retry_wait')
    expect(row.nextAttemptAt - now).toBe(15_000 * 2 ** i)
    now = row.nextAttemptAt
  }
  expect(job().state).toBe('permanent_failed')
  now += 300_000
  expect(await run()).toBe(false)
})

test('restart preserves retry, expired messages are skipped', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pero-push-'))
  const path = join(dir, 'test.sqlite')
  db.close()
  try {
    open(path)
    await register()
    insert()
    await runPushOnce(db, credentials, { ...io, post: async () => new Response(null, { status: 503 }) }, () => now)
    db.close()
    open(path)
    expect(await run()).toBe(false)
    now = job().nextAttemptAt
    await run()
    expect(job()).toMatchObject({ state: 'accepted', attempts: 2 })
    insert()
    now += 3_600_000
    await run()
    expect(sent).toHaveLength(1)
    expect(db.query('SELECT state FROM push_outbox ORDER BY id DESC LIMIT 1').get()).toEqual({ state: 'skipped' })
  } finally {
    db.close()
    rmSync(dir, { recursive: true, force: true })
    open()
  }
})

test('expired lease is reclaimed, late 410 cannot revoke device after another worker accepts', async () => {
  await register()
  insert()
  const slow = Promise.withResolvers<Response>()
  const pending = Promise.withResolvers<void>()
  const first = runPushOnce(db, credentials, { ...io, post: () => { pending.resolve(); return slow.promise } }, () => now)
  await pending.promise
  expect(db.inTransaction).toBe(false)
  now += 2000
  expect(await run()).toBe(false)
  now += 60_000
  expect(await run()).toBe(true)
  slow.resolve(new Response(null, { status: 410 }))
  await first
  expect(job()).toMatchObject({ state: 'accepted', attempts: 2 })
  expect((await api(devices)).devices[0].active).toBe(true)
})
