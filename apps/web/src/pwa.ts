let registration: Promise<ServiceWorkerRegistration | null> | undefined

function serviceWorkers() {
  // Some browser privacy settings throw on access rather than hiding the API.
  try { return navigator.serviceWorker } catch { return undefined }
}

export function registerPwa() {
  const workers = serviceWorkers()
  if (!window.isSecureContext || !workers?.register) return
  // The browser activates an update after the previous clients close, not mid-edit.
  registration ??= Promise.resolve()
    .then(() => workers.register('/sw.js', { scope: '/', updateViaCache: 'none' }))
    .then(() => workers.ready)
    .catch(() => {
      registration = undefined
      return null
    })
  return registration
}

export async function setBadge(count: number) {
  if (!Number.isSafeInteger(count) || count < 0) return
  try {
    if (count === 0) await navigator.clearAppBadge?.()
    else await navigator.setAppBadge?.(count)
  } catch { /* Badging is optional, even with notification permission. */ }
}

const deviceKey = 'pero.pushDeviceId'
let memoryId: string | null = null

export function rememberDevice(id: string | null) {
  memoryId = id
  try {
    if (id) localStorage.setItem(deviceKey, id)
    else localStorage.removeItem(deviceKey)
  } catch { /* Private windows may only support in-memory identification. */ }
}

export function deviceId() {
  try { return localStorage.getItem(deviceKey) } catch { return memoryId }
}

async function pushManager() {
  // ready can remain pending indefinitely when installation fails.
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const timeout = new Promise<null>(resolve => { timer = setTimeout(() => resolve(null), 10000) })
    const worker = await Promise.race([registerPwa(), timeout])
    if (!worker?.pushManager) throw new Error('Не удалось запустить службу уведомлений.')
    return worker.pushManager
  } finally { clearTimeout(timer) }
}

export async function pushStatus() {
  if (!window.isSecureContext) return 'insecure'
  if (!serviceWorkers()?.register || typeof window.Notification?.requestPermission !== 'function'
    || !window.PushManager || !window.ServiceWorkerRegistration?.prototype.showNotification) return 'unsupported'
  if (Notification.permission === 'denied') return 'denied'
  if (Notification.permission !== 'granted') return 'prompt'
  try {
    const subscription = await (await pushManager()).getSubscription()
    if (subscription && (subscription.expirationTime == null || subscription.expirationTime > Date.now())) return 'subscribed'
    return 'ready'
  } catch { return 'unavailable' }
}

// Called directly by the enable button, before any network request or other await.
export async function subscribe(publicKey: string) {
  if (Notification.permission === 'default') await Notification.requestPermission()
  if (Notification.permission !== 'granted') throw new Error('Разрешение на уведомления не получено.')
  const manager = await pushManager()
  const key = publicKey.replace(/-/g, '+').replace(/_/g, '/')
  const applicationServerKey = Uint8Array.from(atob(key), char => char.charCodeAt(0))
  const subscription = await manager.subscribe({ userVisibleOnly: true, applicationServerKey })
  const { keys } = subscription.toJSON()
  if (!keys?.auth || !keys.p256dh) throw new Error('Браузер не создал подписку.')
  return { endpoint: subscription.endpoint, keys: { auth: keys.auth, p256dh: keys.p256dh } }
}

export async function unsubscribe() {
  const subscription = await (await pushManager()).getSubscription()
  if (subscription && !await subscription.unsubscribe()) throw new Error('Не удалось отключить подписку браузера.')
}
