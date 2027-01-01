import type { PushDevice } from '@blog/shared'
import type { Database } from 'bun:sqlite'
import { z } from 'zod'
import { fail, safeError } from './domain'
import { settings, updateSettings } from './push-policy'
import { enqueueTest, revoke } from './push-queue'
import { trustedEndpoint, validKeys, vapid } from './push-transport'
import type { Store } from './store'

export { initPush, enqueuePush } from './push-queue'
export { startPushWorker } from './push-worker'

const label = z.string().trim().min(1).max(80).regex(/^[^\p{Cc}<>]+$/u)
const registration = z.strictObject({
  endpoint: z.string().refine(trustedEndpoint), label,
  keys: z.strictObject({ auth: z.string().length(22), p256dh: z.string().length(87) }).refine(validKeys),
})
const columns = 'id,label,active,createdAt,lastAcceptedAt'
type DeviceRow = Omit<PushDevice, 'active'> & { active: number }
function device(row: DeviceRow): PushDevice {
  return { ...row, active: !!row.active }
}
function getDevice(db: Database, id: string) {
  const row = db.query<DeviceRow, [string]>(`SELECT ${columns} FROM push_subscriptions WHERE id=?`).get(id)
  if (!row) fail('NOT_FOUND', 'Устройство не найдено')
  return { device: device(row) }
}

function register(db: Database, input: unknown) {
  const { endpoint, label, keys: { auth, p256dh } } = registration.parse(input)
  const now = Date.now()
  const timestamp = new Date(now).toISOString()
  const old = db.query<{ id: string; auth: string; p256dh: string; active: number }, [string]>(
    'SELECT id,auth,p256dh,active FROM push_subscriptions WHERE endpoint=?').get(endpoint)
  if (old?.active && old.auth === auth && old.p256dh === p256dh) {
    db.query('UPDATE push_subscriptions SET label=?,lastCheckedAt=? WHERE id=?').run(label, timestamp, old.id)
    return getDevice(db, old.id)
  }
  if (old) revoke(db, old.id, now)
  if (!old && db.query('SELECT 1 FROM push_subscriptions LIMIT 1 OFFSET 31').get()) {
    const removed = db.query(`DELETE FROM push_subscriptions WHERE id=(SELECT id FROM push_subscriptions
      WHERE active=0 ORDER BY revokedAt LIMIT 1)`).run()
    if (!removed.changes) fail('CONFLICT', 'Достигнут лимит устройств')
  }
  const id = old?.id ?? crypto.randomUUID()
  db.query(`INSERT INTO push_subscriptions(id,endpoint,auth,p256dh,label,createdAt,lastCheckedAt,active,sinceSeq)
    VALUES(?,?,?,?,?,?,?,1,(SELECT coalesce(max(seq),0) FROM assistant_events))
    ON CONFLICT(endpoint) DO UPDATE SET auth=excluded.auth,p256dh=excluded.p256dh,label=excluded.label,
      active=1,revokedAt=NULL,lastCheckedAt=excluded.lastCheckedAt,lastAcceptedAt=NULL,sinceSeq=excluded.sinceSeq`)
    .run(id, endpoint, auth, p256dh, label, timestamp, timestamp)
  return getDevice(db, id)
}

async function json(request: Request) {
  const reader = request.body?.getReader()
  if (!reader) fail('INVALID_ARGUMENT', 'Нужен JSON-объект')
  const bytes = new Uint8Array(8192)
  let length = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    if (length + value.byteLength > bytes.length) {
      void reader.cancel().catch(() => {})
      fail('INVALID_ARGUMENT', 'Слишком большой запрос')
    }
    bytes.set(value, length)
    length += value.byteLength
  }
  return JSON.parse(new TextDecoder().decode(bytes.subarray(0, length))) as unknown
}

const base = '/api/v2/assistant'
const prefs = `${base}/notification-settings`
const subscriptions = `${base}/push/subscriptions`
async function route(request: Request, db: Database) {
  const { pathname, search } = new URL(request.url)
  const { method } = request
  if (search) fail('INVALID_ARGUMENT', 'Параметры запроса не поддерживаются')
  if (method === 'GET') {
    if (pathname === prefs) return { settings: settings(db) }
    if (pathname === `${base}/push/config`) {
      const config = vapid()
      return { publicKey: config?.publicKey ?? null, enabled: !!config }
    }
    if (pathname === subscriptions) {
      const rows = db.query<DeviceRow, []>(`SELECT ${columns} FROM push_subscriptions ORDER BY active DESC,createdAt DESC,id`).all()
      return { devices: rows.map(device) }
    }
  }
  if (method === 'PATCH' && pathname === prefs) {
    const input = await json(request)
    return db.transaction(() => ({ settings: updateSettings(db, input) })).immediate()
  }
  if (method === 'POST' && (pathname === subscriptions || pathname === `${base}/push/test`)) {
    if (!vapid()) fail('UNAVAILABLE', 'Push не настроен')
    const input = await json(request)
    return db.transaction(() => pathname === subscriptions ? register(db, input)
      : enqueueTest(db, z.strictObject({ id: z.uuid() }).parse(input).id)).immediate()
  }
  if ((method === 'DELETE' || method === 'PATCH') && pathname.startsWith(`${subscriptions}/`)) {
    const id = z.uuid().parse(pathname.slice(subscriptions.length + 1))
    const changes = method === 'PATCH' ? z.strictObject({ label }).parse(await json(request)) : null
    if (!changes && request.body) fail('INVALID_ARGUMENT', 'Запрос не должен содержать тело')
    return db.transaction(() => {
      if (changes) db.query('UPDATE push_subscriptions SET label=? WHERE id=?').run(changes.label, id)
      else revoke(db, id, Date.now())
      return getDevice(db, id)
    }).immediate()
  }
  fail('NOT_FOUND', 'Маршрут не найден')
}

// The caller authenticates the owner and checks Origin/CSRF before dispatching here.
export async function pushRest(request: Request, store: Store): Promise<Response> {
  const headers = { 'cache-control': 'no-store' }
  try { return Response.json(await route(request, store.db), { headers }) }
  catch (error) {
    const safe = safeError(error)
    return Response.json(safe.body(), { status: safe.status, headers })
  }
}
