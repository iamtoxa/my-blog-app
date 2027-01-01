import { expect, test } from 'bun:test'
import { runInNewContext } from 'node:vm'
import { deviceId, pushStatus, registerPwa, rememberDevice, setBadge, subscribe, unsubscribe } from './pwa'

const asset = (name: string) => Bun.file(new URL(`../public/${name}`, import.meta.url))
const source = await asset('sw.js').text()
const origin = 'https://pero.invalid'
const id = 'a4d54d79-08c4-432a-ad42-bc0284c52f88'

test('standalone manifest and PNG dimensions match the root install scope', async () => {
  const manifest = await asset('manifest.webmanifest').json()
  expect(manifest).toMatchObject({ name: 'Перо', short_name: 'Перо', id: '/', scope: '/', start_url: '/', display: 'standalone' })
  expect(manifest.icons.some((icon: { purpose: string }) => icon.purpose === 'maskable')).toBe(true)
  for (const [file, size] of [['icon-192.png', 192], ['icon-512.png', 512], ['icon-maskable.png', 512], ['apple-touch-icon.png', 180]] as const) {
    const png = Buffer.from(await asset(file).arrayBuffer())
    expect(png.toString('ascii', 1, 4)).toBe('PNG')
    expect([png.readUInt32BE(16), png.readUInt32BE(20)]).toEqual([size, size])
    if (size !== 180) expect(manifest.icons).toContainEqual(expect.objectContaining({ src: '/' + file, sizes: `${size}x${size}`, type: 'image/png' }))
  }
})

function worker(fetch = async (): Promise<Response> => { throw new Error('offline') }) {
  const handlers: Record<string, (event: object) => void> = {}
  const notices: { title: string; options: NotificationOptions }[] = []
  const badges: number[] = []
  const opened: string[] = []
  const messages: unknown[] = []
  let focused = 0
  const windows: { url: string; focus(): void; postMessage(message: unknown): void }[] = [
    { url: origin + '/api/docs', focus() { throw new Error('not the app') }, postMessage() { messages.push('docs') } },
  ]
  const self = {
    location: { origin }, addEventListener(name: string, handler: (event: object) => void) { handlers[name] = handler },
    clients: { matchAll: async () => windows, openWindow: (url: string) => opened.push(url) },
    registration: { showNotification: async (title: string, options: NotificationOptions) => { notices.push({ title, options }) } },
    navigator: { setAppBadge: (n: number) => badges.push(n), clearAppBadge: () => badges.push(0) },
  }
  runInNewContext(source, { self, URL, Response, fetch })
  async function dispatch(name: string, event: object) {
    let work: Promise<unknown> | undefined
    handlers[name]({ ...event, waitUntil(promise: Promise<unknown>) { work = promise } })
    expect(work).toBeDefined()
    await work
  }
  return {
    self, notices, badges, opened, messages, dispatch,
    addWindow() {
      windows.push({ url: origin + '/?assistant=feed', focus() { focused++ }, postMessage(message) { messages.push(message) } })
    },
    focused: () => focused,
    async click(eventId: unknown) {
      let closed = false
      await dispatch('notificationclick', { notification: { data: { eventId }, close() { closed = true } } })
      expect(closed).toBe(true)
    },
    navigate(path: string, mode = 'navigate') {
      let response: Promise<Response> | undefined
      handlers.fetch({ request: { url: new URL(path, origin).href, mode, method: 'GET' }, respondWith(result: Promise<Response>) { response = result } })
      return response
    },
  }
}

test('push is visible, tagged by event, updates badge and refreshes only app windows', async () => {
  const sw = worker()
  sw.addWindow()
  const payload = { title: 'Перо', body: 'Работа завершена', category: 'task', eventId: id, badge: 4 }
  await sw.dispatch('push', { data: { json: () => payload } })
  expect(sw.notices[0]).toMatchObject({ title: payload.title, options: { body: payload.body, tag: `assistant-${id}`, data: { eventId: id } } })
  expect(sw.messages).toEqual([{ type: 'assistant-refresh' }])
  await sw.dispatch('push', { data: { json: () => ({ ...payload, badge: 0 }) } })
  expect(sw.badges).toEqual([4, 0])
  sw.self.navigator.setAppBadge = () => { throw new Error('unavailable') }
  await sw.dispatch('push', { data: { json: () => payload } })
  await sw.dispatch('push', { data: { json: () => { throw new Error('not JSON') } } })
  expect(sw.notices[3].options.data).toEqual({ eventId: null })
})

test('click focuses an existing editor without navigating; cold starts only use internal deep links', async () => {
  const sw = worker()
  await sw.click(id)
  await sw.click(null)
  await sw.click(id + '&redirect=https://other.invalid')
  expect(sw.opened).toEqual([`/?assistant=${id}`, '/?assistant=feed', '/?assistant=feed'])
  sw.addWindow()
  await sw.click(id)
  await sw.click(null)
  expect(sw.opened).toHaveLength(3)
  expect(sw.focused()).toBe(2)
  expect(sw.messages).toEqual([{ type: 'assistant-open', eventId: id }, { type: 'assistant-open', eventId: null }])
})

test('only root navigation gets offline fallback; API, documents and auth failures pass through', async () => {
  const sw = worker()
  for (const path of ['/mcp', '/api/session', '/api/v2/assistant/notification-settings', '/api/report.pdf', '/assets/main.js', 'https://other.invalid/']) {
    expect(sw.navigate(path)).toBeUndefined()
  }
  expect(sw.navigate('/', 'cors')).toBeUndefined()
  const offline = await sw.navigate('/?assistant=' + id)
  expect(offline?.headers.get('cache-control')).toBe('no-store')
  expect(await offline?.text()).toContain('Нет связи')
  for (const status of [401, 403]) {
    const denied = new Response(null, { status })
    expect(await worker(async () => denied).navigate('/')).toBe(denied)
  }
})

test('registration and status do not prompt, denied stays denied, only the device ID persists', async () => {
  const original = new Map<string, PropertyDescriptor | undefined>()
  function replace(key: string, value: unknown) {
    original.set(key, Object.getOwnPropertyDescriptor(globalThis, key))
    Object.defineProperty(globalThis, key, { configurable: true, value })
  }
  const storage = new Map<string, string>()
  const badges: number[] = []
  let prompts = 0, registrations = 0, subscribed = false
  const permission = { permission: 'default', requestPermission() { prompts++; return permission.permission = 'granted' } }
  const subscription = {
    endpoint: origin + '/mock', toJSON: () => ({ keys: { auth: 'mock', p256dh: 'mock' }, expirationTime: null }),
    unsubscribe() { subscribed = false; return true },
  }
  const pushManager = {
    getSubscription: () => subscribed ? subscription : null,
    subscribe(options: PushSubscriptionOptionsInit) {
      expect(options).toEqual({ userVisibleOnly: true, applicationServerKey: new Uint8Array([251, 255]) })
      subscribed = true
      return subscription
    },
  }
  try {
    const page = { isSecureContext: true, PushManager: {}, ServiceWorkerRegistration: { prototype: { showNotification() {} } } }
    replace('window', page)
    let blocked = true
    const workers = { register: async () => { registrations++ }, ready: Promise.resolve({ pushManager }) }
    replace('navigator', {
      get serviceWorker() {
        if (blocked) throw new DOMException('Storage blocked', 'SecurityError')
        return workers
      },
      setAppBadge: (n: number) => badges.push(n), clearAppBadge: () => badges.push(0),
    })
    replace('localStorage', { getItem: storage.get.bind(storage), setItem: storage.set.bind(storage), removeItem: storage.delete.bind(storage) })
    expect(registerPwa()).toBeUndefined()
    expect(await pushStatus()).toBe('unsupported')
    blocked = false
    expect(await pushStatus()).toBe('unsupported')
    Object.assign(page, { Notification: permission })
    replace('Notification', permission)
    await registerPwa()
    expect(await pushStatus()).toBe('prompt')
    permission.permission = 'denied'
    expect(await pushStatus()).toBe('denied')
    await expect(subscribe('-_8')).rejects.toThrow()
    expect(prompts).toBe(0)
    permission.permission = 'default'
    const pending = subscribe('-_8')
    expect(prompts).toBe(1)
    expect(await pending).toEqual({ endpoint: subscription.endpoint, keys: subscription.toJSON().keys })
    rememberDevice(id)
    expect(deviceId()).toBe(id)
    expect([...storage.values()]).toEqual([id])
    expect(await pushStatus()).toBe('subscribed')
    await unsubscribe()
    rememberDevice(null)
    expect(storage.size).toBe(0)
    expect(await pushStatus()).toBe('ready')
    expect(registrations).toBe(1)
    for (const count of [3, -1, NaN, 0]) await setBadge(count)
    expect(badges).toEqual([3, 0])
  } finally {
    for (const [key, descriptor] of original) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor)
      else Reflect.deleteProperty(globalThis, key)
    }
  }
})
