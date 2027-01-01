import { chromium } from 'playwright-core'
import { strict as assert } from 'node:assert'

const origin = 'http://127.0.0.1:39101'
const api = 'http://127.0.0.1:39102'
const secret = crypto.randomUUID()
const token = crypto.randomUUID()
const password = crypto.randomUUID()
const start = (entry: string, env: Record<string, string>) => Bun.spawn(['bun', entry], {
  env: { ...process.env, LOCAL_DEV: 'true', API_SECRET: secret, ...env }, stdout: 'inherit', stderr: 'inherit',
})
const backend = start('apps/api/dist/index.js', { API_PORT: '39102', DATABASE_PATH: ':memory:', DEMO_DATA: 'true' })
const web = start('apps/web/server/index.ts', { API_URL: api, WEB_PORT: '39101', PUBLIC_ORIGIN: origin, APP_PASSWORD: password, MCP_TOKEN: token })
async function ready(base: string) {
  for (let i = 0; i < 80; i++) {
    if (await fetch(base + '/health').then(r => r.ok, () => false)) return
    await Bun.sleep(100)
  }
  throw new Error('Not ready: ' + base)
}
try {
  await Promise.all([ready(api), ready(origin)])
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 980 } })
    page.setDefaultTimeout(5000)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('request', req => { if (!req.url().startsWith(origin + '/')) errors.push(req.url()) })
    await page.goto(origin)
    await page.getByLabel('Пароль').fill(password)
    await page.getByText('Войти', { exact: true }).click()
    await page.getByText('Топ-5 кофеен города').first().waitFor()
    await page.evaluate(() => document.fonts.ready)
    if (process.argv.includes('--screenshots')) await page.screenshot({ path: '.turbo/desktop.png', fullPage: true })
    for (const width of [1130, 860, 768, 390, 320]) {
      await page.setViewportSize({ width, height: 844 })
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `overflow at ${width}px`)
      if (width === 390 && process.argv.includes('--screenshots')) await page.screenshot({ path: '.turbo/mobile.png', fullPage: true })
    }
    const click = (name: string) => page.getByRole('button', { name, exact: true }).click()
    await click('Банк идей')
    await click('Новая идея')
    await page.getByLabel('Заголовок').fill('Из браузера в MCP')
    await click('Сохранить')
    await page.getByText('Из браузера в MCP').click()
    await click('Назначить дату публикации')
    await page.getByRole('dialog').getByRole('button', { name: 'Запланировать' }).click()
    await page.locator('dialog').waitFor({ state: 'detached' })
    await click('Список')
    await page.getByText('Из браузера в MCP').waitFor()
    async function tool(name: string, args: object) {
      const result = await fetch(origin + '/mcp', {
        method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
      })
      assert.equal(result.status, 200)
      return result.text()
    }
    assert.match(await tool('list_publications', {}), /Из браузера в MCP/)
    assert.match(await tool('create_idea', { title: 'Идея из MCP', channel: 'blog' }), /Идея из MCP/)
    await page.reload()
    await click('Банк идей')
    await page.getByText('Идея из MCP').waitFor()
    assert.deepEqual(errors, [])
    console.log('Chrome: login, responsive layout, idea → calendar → MCP OK')
  } finally { await browser.close() }
} finally {
  backend.kill(); web.kill()
  await Promise.all([backend.exited, web.exited])
}
