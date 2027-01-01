import { createApp } from './app'
import { openStore } from './store'

const secret = Bun.env.API_SECRET
if (!secret?.trim()) throw new Error('Не задан API_SECRET')

const port = Number(Bun.env.API_PORT ?? 4000)
if (!Number.isInteger(port) || port < 1 || port > 65535) {
  throw new Error('API_PORT должен быть целым числом от 1 до 65535')
}

const path = Bun.env.DATABASE_PATH ?? './blog.sqlite'
const local = Bun.env.LOCAL_DEV === 'true'
const demo = local && Bun.env.DEMO_DATA === 'true' && !(await Bun.file(path).exists())
const store = openStore(path)
if (demo) (await import('./demo')).seed(store)
createApp(store, secret).listen({ port, maxRequestBodySize: 1024 * 1024, hostname: local ? '127.0.0.1' : '0.0.0.0' })
