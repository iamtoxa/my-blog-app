import { expect, test } from 'bun:test'
import { resolve } from 'node:path'
import type { Route } from 'playwright-core'
import type { InboxRequest } from '@blog/shared'
import type { Submission } from './InboxApi'

// Exercise the real session, navigation and disabled header query. All network traffic is intercepted.
test.if(Bun.env.ASSISTANT_BROWSER === '1')('owner dialog, retries, status polling, push, badge and settings', async () => {
  const { chromium } = await import('playwright-core')
  const { build } = await import('vite')
  const { default: react } = await import('@vitejs/plugin-react')
  const { default: tailwind } = await import('@tailwindcss/vite')
  const bundle = await build({ root: resolve(import.meta.dir, '..'), configFile: false, logLevel: 'error',
    build: { write: false }, plugins: [react(), tailwind()] })
  if (!('output' in bundle)) throw Error('Expected one browser bundle')
  const browser = await chromium.launch({ channel: 'chrome' })
  try {
    const page = await browser.newPage({ serviceWorkers: 'block' })
    page.setDefaultTimeout(6000)
    const errors: string[] = []
    page.on('pageerror', e => errors.push(e.message))
    const now = new Date().toISOString()
    const old = new Date(Date.now() - 455000).toISOString()
    const eventId = crypto.randomUUID()
    const originalId = crypto.randomUUID()
    const event = { id: eventId, category: 'question', severity: 'attention', actorKind: 'producer', status: 'needs_action',
      title: 'Какой период?', body: '<img src=x onerror=alert(1)>', createdAt: now, occurredAt: now, readAt: null,
      pushPolicy: 'default', operationId: null, summary: {}, related: [{ kind: 'assistant_request', id: originalId }, { kind: 'artifact', id: 'pdf' }] } as const
    const file = { artifactId: 'pdf', fileName: 'документ'.repeat(12) + '.pdf', sizeBytes: 1500, status: 'ready' as const,
      mimeType: 'application/pdf' as const, sha256: 'abc' }
    function make(sequence: number, body: string): InboxRequest {
      return { id: crypto.randomUUID(), clientRequestId: crypto.randomUUID(), actorKind: 'owner', sequence, body,
        status: 'queued', signalState: 'pending', revision: 1, createdAt: now, updatedAt: now, attempts: 0, threadId: 'main',
        progressText: null, lastErrorCode: null, cancellationRequestedAt: null, signalAcceptedAt: null, signalErrorCode: null,
        responseEventId: null, claimedAt: null, finishedAt: null, pushQueuedAt: null, related: [], response: null, artifacts: [], replyToRequestId: null, retryOfRequestId: null }
    }
    const original: InboxRequest = { ...make(1, 'Разбери статистику'), id: originalId, status: 'awaiting_input', responseEventId: event.id,
      response: { ...event, related: [...event.related] }, artifacts: [file], claimedAt: old, finishedAt: now }
    const failed: InboxRequest = { ...make(2, 'Проверь идею'), status: 'failed' }
    const queued: InboxRequest = { ...make(3, 'План'), signalState: 'dead', createdAt: old, revision: 7 }
    const rows = [queued, failed]
    const posts: Submission[] = []
    const actions: string[] = []
    const cursors: string[] = []
    let unread = 2
    let read = false
    let gets = 0
    const handle = (route: Route) => {
      const req = route.request()
      const { pathname, searchParams } = new URL(req.url())
      const path = pathname.slice(1) || 'index.html'
      const asset = bundle.output.find(x => x.fileName === path)
      if (asset) return route.fulfill({ contentType: path.endsWith('html') ? 'text/html' : path.endsWith('css') ? 'text/css' : path.endsWith('js') ? 'text/javascript' : 'font/woff2',
        body: asset.type === 'chunk' ? asset.code : Buffer.from(asset.source) })
      if (path === 'api/session') return route.fulfill({ json: { authenticated: true, protected: true } })
      if (path === 'api/v2/settings') return route.fulfill({ json: { settings: { name: 'Перо', timezone: 'Europe/Moscow', weeklyTarget: 1, restWeekdays: [] } } })
      if (path === 'api/v2/topics') return route.fulfill({ json: { topics: [] } })
      if (path === 'api/v2/assistant/events') return route.fulfill({ json: { events: [{ ...event, readAt: read ? now : null }], unreadCount: unread, cutoff: 1, nextCursor: null } })
      if (path.endsWith(`events/${eventId}/read`)) { read = true; unread = 1; return route.fulfill({ status: 204 }) }
      if (path.endsWith(`events/${eventId}`)) return route.fulfill({ json: { event: { ...event, readAt: read ? now : null }, related: event.related, artifacts: [file] } })
      if (path.endsWith('requests/integration/status')) return route.fulfill({ json: { queueEnabled: true, signalEnabled: false,
        queuedCount: 1, needsReviewCount: 2, oldestQueuedAt: old, lastClaimedAt: now, lastResponseAt: now, lastAcceptedAt: null, degradedReason: 'Сигнал отключён' } })
      if (path.endsWith(`requests/${originalId}`)) return route.fulfill({ json: { request: original } })
      if (path === 'api/v2/assistant/requests') {
        if (req.method() === 'POST') {
          const payload: Submission = req.postDataJSON()
          posts.push(payload)
          if (posts.length === 1) return route.abort('failed')
          const item = { ...make(rows.length + 2, payload.body), ...payload }
          rows.unshift(item)
          return route.fulfill({ status: 201, json: { request: item, action: 'created', signalState: 'pending' } })
        }
        gets++
        const cursor = searchParams.get('cursor')
        const status = searchParams.get('status')
        if (cursor) cursors.push(cursor)
        const requests = cursor ? [original] : rows.filter(row => !status || row.status === status)
        return route.fulfill({ json: { requests, nextCursor: cursor || status ? null : 'a+b/c=',
          activeCount: rows.filter(row => ['queued', 'in_progress'].includes(row.status)).length } })
      }
      if (path.includes('/requests/') && req.method() === 'POST') {
        const row = rows.find(row => path.includes(row.id))!
        const action = path.split('/').at(-1)
        actions.push(`${action}:${req.postData()}`)
        if (action === 'resignal') { row.signalState = 'accepted'; row.signalAcceptedAt = now }
        else if (row.status === 'in_progress') row.cancellationRequestedAt = now
        else row.status = 'cancelled'
        row.revision++
        return route.fulfill({ json: { request: row, action, signalState: row.signalState } })
      }
      return route.fulfill({ status: 404 })
    }
    await page.route('**/*', handle)
    const button = (name: string) => page.getByRole('button', { name, exact: true })
    const text = (value: string) => page.getByText(value, { exact: true })
    const input = page.getByLabel('Сообщение ассистенту')
    const badge = button('Ассистент').locator('b')
    const push = (type: string) => page.evaluate(({ type, eventId }) => {
      navigator.serviceWorker.dispatchEvent(new MessageEvent('message', { data: { type, eventId } }))
    }, { type, eventId })
    await page.goto(`https://pero.test/?assistant=${eventId}`)
    const sheet = page.getByRole('dialog')
    await sheet.getByText(original.body).waitFor()
    await sheet.getByRole('button', { name: 'Отметить непрочитанным' }).waitFor()
    await sheet.getByRole('button', { name: 'Открыть диалог' }).click()
    await text(event.body).waitFor()
    expect(await page.locator('article img').count()).toBe(0)
    expect(await page.getByRole('link', { name: 'Скачать' }).getAttribute('href')).toBe('/api/v2/assistant/artifacts/pdf/file?download=true')
    await badge.filter({ hasText: '1' }).waitFor()
    for (const width of [320, 390, 430, 860, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
        [...document.querySelectorAll('article, form, [role=region]')].every(el => el.scrollWidth <= el.clientWidth + 1))).toBe(true)
    }
    await button('Уточнить').click()
    await input.fill('За месяц')
    await input.press('Shift+Enter')
    await page.keyboard.insertText('А')
    await input.press('Enter')
    await button('Повторить отправку').waitFor()
    expect(await input.inputValue()).toBe('За месяц\nА')
    expect(await input.isEditable()).toBe(false)
    await button('Настройки').click()
    await text('Ограничение: Сигнал отключён').waitFor()
    await button('Ассистент').click()
    await button('Диалог').click()
    await button('Повторить отправку').click()
    await text('Отправлено').waitFor()
    expect(posts[0]).toEqual(posts[1])
    expect(posts[0].replyToRequestId).toBe(originalId)
    expect(posts[0].clientRequestId).toMatch(/^[a-f0-9-]{36}$/)
    expect(await badge.textContent()).toBe('1')
    await button('Показать предыдущие').click()
    await text(original.body).waitFor()
    expect(cursors).toContain('a+b/c=')
    await page.getByText(/Ожидание: 7 мин/).waitFor()
    await button('Повторить сигнал').click()
    await page.getByText(/Сигнал передан/).waitFor()
    await page.locator(`[data-request-id="${queued.id}"]`).getByRole('button', { name: 'Отменить' }).click()
    await page.locator('[data-status="cancelled"]').waitFor()
    expect(actions).toEqual(['resignal:{}', 'cancel:{"expectedRevision":8}'])
    const running = rows[0]
    running.status = 'in_progress'
    running.claimedAt = now
    running.progressText = 'Сверяю публикации'
    await text(running.progressText).waitFor()
    await button('Запросить отмену').click()
    await text('Запрошена отмена').waitFor()
    await page.getByLabel('Статус запроса').selectOption('failed')
    await button('Повторить запрос').click()
    expect(await button('Отправить').isDisabled()).toBe(true)
    await page.getByRole('checkbox').check()
    await button('Отправить').click()
    await text('Отправлено').waitFor()
    expect(posts[2].retryOfRequestId).toBe(failed.id)
    expect(posts[2].clientRequestId).not.toBe(posts[0].clientRequestId)
    await page.setViewportSize({ width: 320, height: 720 })
    await input.fill('Черновик')
    await input.press('Enter')
    expect(await input.inputValue()).toBe('Черновик\n')
    await page.context().setOffline(true)
    await button('Отправить').click()
    await button('Повторить отправку').waitFor()
    await page.context().setOffline(false)
    await page.evaluate(() => window.dispatchEvent(new Event('focus')))
    expect(posts.length).toBe(3)
    await button('Повторить отправку').click()
    await text('Отправлено').waitFor()
    expect(posts[3].replyToRequestId).toBeUndefined()
    expect(posts[3].retryOfRequestId).toBeUndefined()
    rows.forEach(row => { row.status = 'completed' })
    unread = 4
    await push('assistant-refresh')
    await badge.filter({ hasText: '4' }).waitFor()
    await page.locator('article').getByText('Готово', { exact: true }).first().waitFor()
    await input.fill('Приватный черновик')
    const idle = gets
    await page.waitForTimeout(3300)
    expect(gets).toBe(idle)
    await push('assistant-open')
    await sheet.getByText(original.body).waitFor()
    await page.keyboard.press('Escape')
    await button('Диалог').click()
    expect(await input.inputValue()).toBe('Приватный черновик')
    expect(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).not.toContain('Приватный черновик')
    const second = await browser.newPage({ serviceWorkers: 'block', isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })
    second.setDefaultTimeout(6000)
    second.on('pageerror', e => errors.push(e.message))
    await second.route('**/*', handle)
    await second.goto('https://pero.test/?assistant=feed')
    await second.getByRole('button', { name: 'Диалог', exact: true }).click()
    await second.locator(`[data-request-id="${rows[0].id}"]`).waitFor()
    expect(await second.getByLabel('Сообщение ассистенту').inputValue()).toBe('')
    rows[0].status = 'needs_review'
    await second.evaluate(() => window.dispatchEvent(new Event('focus')))
    await second.locator('[data-status="needs_review"]').waitFor()
    await second.reload()
    await second.getByRole('button', { name: 'Ассистент', exact: true }).click()
    await second.getByRole('button', { name: 'Диалог', exact: true }).click()
    await second.locator('[data-status="needs_review"]').waitFor()
    expect(errors).toEqual([])
  } finally { await browser.close() }
}, 45000)
