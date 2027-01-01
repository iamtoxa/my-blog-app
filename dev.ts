const port = process.env.WEB_PORT || '3000'
const apiPort = process.env.API_PORT || '4000'
const token = process.env.MCP_TOKEN || crypto.randomUUID()
if (!process.env.MCP_TOKEN) console.log('Для подключения внешнего MCP-клиента задайте MCP_TOKEN в .env')
console.log(`Перо: http://localhost:${port}`)
const child = Bun.spawn(['bun', 'x', '--no-install', 'turbo', 'run', 'dev'], {
  stdout: 'inherit', stderr: 'inherit', stdin: 'inherit',
  env: {
    ...process.env, LOCAL_DEV: 'true', API_PORT: apiPort, WEB_PORT: port,
    PUBLIC_ORIGIN: `http://localhost:${port}`, API_URL: `http://127.0.0.1:${apiPort}`,
    API_SECRET: process.env.API_SECRET || crypto.randomUUID(), MCP_TOKEN: token,
    DATABASE_PATH: process.env.DATABASE_PATH || './dev.sqlite', DEMO_DATA: process.env.DEMO_DATA || 'true',
  },
})
process.exit(await child.exited)
