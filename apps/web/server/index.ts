import { createBff } from './bff'

const env = Bun.env
const local = env.LOCAL_DEV === 'true'
const bff = createBff({
  api: new URL(env.API_URL!).origin, origin: new URL(env.PUBLIC_ORIGIN!).origin,
  secret: env.API_SECRET!, password: env.APP_PASSWORD || '', token: env.MCP_TOKEN!, local,
  producerToken: env.MCP_PRODUCER_TOKEN, apiToken: env.API_TOKEN,
})
const dist = new URL('../dist/', import.meta.url)
const pwaFiles = new Map([
  ['/manifest.webmanifest', 'application/manifest+json; charset=utf-8'],
  ['/sw.js', 'text/javascript; charset=utf-8'],
  ['/icon-192.png', 'image/png'], ['/icon-512.png', 'image/png'],
  ['/icon-maskable.png', 'image/png'], ['/apple-touch-icon.png', 'image/png'],
])
const server = Bun.serve({
  port: Number(env.WEB_PORT || 3000), hostname: local ? '127.0.0.1' : '0.0.0.0',
  maxRequestBodySize: 1024 * 1024,
  async fetch(req) {
    const path = new URL(req.url).pathname
    if (path === '/health') return Response.json({ ok: true })
    if (path.startsWith('/api/') || path === '/mcp') {
      const response = await bff(req)
      response.headers.set('cache-control', 'no-store')
      return response
    }
    const type = pwaFiles.get(path)
    if (type || path === '/' || /^\/(?:assets|art)\/[\w.-]+\.(?:css|js|woff2|svg)$/.test(path) || path === '/logo.svg') {
      const file = Bun.file(new URL(path === '/' ? 'index.html' : path.slice(1), dist))
      if (await file.exists()) return new Response(file, { headers: {
        'Content-Security-Policy': "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'",
        'X-Content-Type-Options': 'nosniff',
        ...(type && { 'Content-Type': type }),
        'Cache-Control': path.startsWith('/assets/') ? 'public, max-age=31536000, immutable'
          : path === '/' || path === '/sw.js' ? 'no-store' : 'no-cache',
      } })
    }
    return new Response(null, { status: 404 })
  },
})
console.log(`Перо: ${server.url}`)
