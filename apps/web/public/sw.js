// Leave updates waiting until old windows close. Never navigate a live editor.
self.addEventListener('fetch', event => {
  const { request } = event
  if (request.mode !== 'navigate' || request.method !== 'GET') return
  const url = new URL(request.url)
  if (url.origin !== self.location.origin || url.pathname !== '/') return

  // No Cache Storage: even the retry page is generated locally, only on network failure.
  event.respondWith(fetch(request).catch(() => new Response(`<!doctype html>
    <html lang="ru"><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Перо · Нет связи</title>
    <style>body{margin:0;display:grid;min-height:100vh;place-items:center;background:#faf9f6;color:#252421;font:16px/1.5 system-ui}
    main{max-width:22rem;padding:24px}b,a{color:#ae3a25}a{display:inline-block;padding:12px 0}</style>
    <main><b>Перо</b><h1>Нет связи</h1><p>Чтобы открыть блог, подключитесь к интернету и попробуйте ещё раз.</p>
    <a href="">Повторить</a></main></html>`, {
    status: 503, headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'" },
  })))
})

function eventId(value) {
  return typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value) ? value : null
}

async function windows() {
  const clients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
  return clients.filter(client => {
    const url = new URL(client.url)
    return url.origin === self.location.origin && url.pathname === '/'
  })
}

async function badge(count) {
  if (!Number.isSafeInteger(count) || count < 0) return
  if (count === 0) await self.navigator.clearAppBadge?.()
  else await self.navigator.setAppBadge?.(count)
}

self.addEventListener('push', event => {
  let data
  try { data = event.data?.json() } catch { /* An empty or invalid push must still be visible. */ }
  const id = eventId(data?.eventId)
  const title = typeof data?.title === 'string' && data.title.trim() ? data.title : 'Перо'
  event.waitUntil(Promise.all([
    self.registration.showNotification(title, {
      body: typeof data?.body === 'string' ? data.body : 'Откройте ленту ассистента',
      icon: '/icon-192.png', tag: id ? `assistant-${id}` : 'assistant-test', data: { eventId: id },
    }),
    badge(data?.badge).catch(() => {}),
    windows().then(clients => clients.forEach(client => client.postMessage({ type: 'assistant-refresh' }))),
  ]))
})

async function openAssistant(id) {
  for (const client of await windows()) {
    try {
      await client.focus()
      client.postMessage({ type: 'assistant-open', eventId: id })
      return
    } catch { /* The window may have closed since matchAll. */ }
  }
  await self.clients.openWindow(`/?assistant=${id ?? 'feed'}`)
}

self.addEventListener('notificationclick', event => {
  event.notification.close()
  event.waitUntil(openAssistant(eventId(event.notification.data?.eventId)))
})
