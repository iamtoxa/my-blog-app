import { expect, test } from 'bun:test'
import { resolve } from 'node:path'

// Exercise the component without starting servers or overwriting the app build.
const entry = `
import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { QueryClientProvider } from '@tanstack/react-query'
import '@fontsource-variable/manrope'
import './base.css'
import app from './App.module.scss'
import { client } from './api'
import { useUI } from './model'
import { Assistant } from './Assistant'
import { Experiments } from './Experiments'
function Test() {
  const [eventId, openEvent] = useState('one')
  const { page, editor } = useUI()
  return <main className={app.wrap}>{page === 'experiments' ? <Experiments/> : <Assistant eventId={eventId} openEvent={openEvent} timezone="Europe/Moscow"/>}
    <output>{editor?.item?.id}</output></main>
}
createRoot(document.getElementById('root')).render(<QueryClientProvider client={client}><Test/></QueryClientProvider>)
`

test.if(Bun.env.ASSISTANT_BROWSER === '1')('deep links, read changes, private PDF, cursor, card and experiment routing on phone and desktop', async () => {
  const { chromium } = await import('playwright-core')
  const { build } = await import('vite')
  const { default: react } = await import('@vitejs/plugin-react')
  const { default: tailwind } = await import('@tailwindcss/vite')
  const result = await build({ root: resolve(import.meta.dir, '..'), configFile: false, logLevel: 'error', build: { write: false }, plugins: [
    { name: 'assistant-harness', enforce: 'pre', transform(code, id) {
      if (id.endsWith('/src/main.tsx')) return entry
    } }, react(), tailwind(),
  ] })
  if (!('output' in result)) throw Error('Expected a single browser bundle')
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage()
    page.setDefaultTimeout(4000)
    const errors: string[] = []
    page.on('pageerror', err => errors.push(err.message))
    const writes: string[] = []
    const searches: URLSearchParams[] = []
    const read = new Set<string>()
    const related = [{ kind: 'assistant_event', id: 'two' }, { kind: 'artifact', id: 'doc' },
      { kind: 'item', id: 'archived', label: 'Архив' }, { kind: 'item', id: 'active', label: 'Идея' }, { kind: 'experiment', id: 'plan' }]
    const event = (id: string) => ({ id, category: 'sync', status: 'partial', actorKind: 'producer', severity: 'attention', title: `Запись ${id}`,
      body: 'x'.repeat(450), related, summary: { snapshotsCreated: 0 }, occurredAt: '2027-01-01T10:00:00Z', createdAt: '2027-01-01T10:00:00Z',
      readAt: read.has(id) ? '2027-01-01T11:00:00Z' : null })
    await page.route('**/*', route => {
      const req = route.request()
      const { pathname, searchParams } = new URL(req.url())
      const path = pathname.slice(1) || 'index.html'
      const asset = result.output.find(x => x.fileName === path)
      if (asset) return route.fulfill({ contentType: path.endsWith('html') ? 'text/html' : path.endsWith('css') ? 'text/css' : path.endsWith('js') ? 'text/javascript' : 'font/woff2',
        body: asset.type === 'chunk' ? asset.code : Buffer.from(asset.source) })
      if (path.startsWith('api/v2/items/')) return route.fulfill({ json: { item: { id: 'active', date: null, archivedAt: path.endsWith('archived') ? 'y' : null } } })
      if (path === 'api/v2/topics') return route.fulfill({ json: { topics: [] } })
      if (!path.startsWith('api/v2/assistant/events')) return route.fulfill({ status: 404 })
      if (req.method() === 'POST') {
        writes.push(path + ':' + req.postData())
        const id = path.split('/').at(-2)!
        if (path.endsWith('/unread')) read.delete(id)
        else read.add(id)
        return route.fulfill({ status: 204 })
      }
      if (path.endsWith('events')) {
        searches.push(searchParams)
        const next = searchParams.has('cursor')
        return route.fulfill({ json: { events: [event(next ? 'older' : 'first')], unreadCount: 2, cutoff: next ? 24 : 30, nextCursor: next ? null : 'a+b' } })
      }
      return route.fulfill({ json: { event: event(path.split('/').at(-1)!), related, artifacts: [
        { artifactId: 'doc', sizeBytes: 5120, fileName: 'документ'.repeat(12) + '.pdf', mimeType: 'application/pdf', status: 'ready' },
      ] } })
    })
    await page.goto('https://pero.test/')
    const dialog = page.getByRole('dialog')
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    await dialog.getByText('Запись one').waitFor()
    await dialog.getByRole('button', { name: 'Отметить непрочитанным' }).waitFor()
    for (const width of [320, 390, 600, 860, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && document.querySelector('dialog')!.scrollWidth <= innerWidth)).toBe(true)
    }
    expect(await dialog.getByRole('link', { name: 'Скачать' }).getAttribute('href')).toBe('/api/v2/assistant/artifacts/doc/file?download=true')
    await dialog.getByText('Связанное событие').click()
    await dialog.getByText('Запись two').waitFor()
    await dialog.getByRole('button', { name: 'Отметить непрочитанным' }).click()
    await dialog.getByRole('button', { name: 'Отметить прочитанным' }).waitFor()
    await page.keyboard.press('Escape')
    await page.getByLabel('Категория', { exact: true }).selectOption('sync')
    await Promise.all([page.waitForRequest(req => new URL(req.url()).searchParams.get('search') === 'отчёт'),
      page.getByRole('searchbox').fill('отчёт')])
    await button('Показать ещё').click()
    await page.getByText('Запись older').waitFor()
    expect(searches.at(-1)?.get('category')).toBe('sync')
    expect(searches.at(-1)?.get('search')).toBe('отчёт')
    expect(searches.at(-1)?.get('cursor')).toBe('a+b')
    await page.setViewportSize({ width: 320, height: 844 })
    await page.getByText('Запись older').click()
    await dialog.getByText('Запись older').waitFor()
    await dialog.getByRole('button', { name: 'Отметить непрочитанным' }).waitFor()
    await dialog.getByRole('button', { name: 'Закрыть событие' }).click()
    await button('Отметить все прочитанными').click()
    await button('Архив').first().click()
    await page.getByText(/Карточка в архиве/).waitFor()
    await button('Идея').first().click()
    await page.locator('output', { hasText: 'active' }).waitFor()
    expect(writes).toEqual(['api/v2/assistant/events/one/read:{}', 'api/v2/assistant/events/two/read:{}',
      'api/v2/assistant/events/two/unread:{}', 'api/v2/assistant/events/older/read:{}', 'api/v2/assistant/events/read-all:{"cutoff":30}'])
    await Promise.all([page.waitForRequest('**/api/v2/experiments/plan'), button('Эксперимент').first().click()])
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 30000)
