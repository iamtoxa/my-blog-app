import { chromium, type Page } from 'playwright-core'
import { strict as assert } from 'node:assert'
import { once } from 'node:events'
import { createServer } from 'node:net'
import { smokeReview } from './review-smoke'

const reviewing = process.argv.includes('--review')

async function freePort() {
  const listener = createServer().listen(0, '127.0.0.1')
  await once(listener, 'listening')
  try {
    const address = listener.address()
    assert(address && typeof address !== 'string')
    return String(address.port)
  } finally { listener.close() }
}
const [webPort, apiPort] = await Promise.all([freePort(), freePort()])
const origin = `http://127.0.0.1:${webPort}`
const api = `http://127.0.0.1:${apiPort}`
const secret = crypto.randomUUID()
const token = crypto.randomUUID()
const producer = crypto.randomUUID()
const apiToken = crypto.randomUUID()
const password = crypto.randomUUID()
const noSignals = { ASSISTANT_SIGNAL_ENABLED: 'false', ASSISTANT_SIGNAL_GITHUB_TOKEN: '' }
const start = (entry: string, env: Record<string, string>) => Bun.spawn(['bun', entry], {
  env: { ...process.env, LOCAL_DEV: 'true', API_SECRET: secret, VAPID_PRIVATE_KEY: '', VAPID_PUBLIC_KEY: '', VAPID_SUBJECT: '', ...env, ...noSignals },
  stdout: 'ignore', stderr: 'ignore', timeout: 90000, killSignal: 'SIGKILL',
})
async function ready(base: string, server: ReturnType<typeof start>) {
  const deadline = Date.now() + 10000
  while (Date.now() < deadline && server.exitCode === null) {
    if (await fetch(base + '/health', { signal: AbortSignal.timeout(1000) }).then(r => r.ok, () => false)) return
    await Bun.sleep(100)
  }
  throw new Error('Not ready: ' + base)
}

async function tool(name: string, args: object, credential = token) {
  const response = await fetch(origin + '/mcp', {
    method: 'POST', signal: AbortSignal.timeout(5000), redirect: 'error',
    headers: { authorization: `Bearer ${credential}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  })
  assert.equal(response.status, 200, name)
  const { result, error } = await response.json()
  assert(!error && !result?.isError && result?.structuredContent,
    `MCP failed: ${name} (${error?.code ?? result?.structuredContent?.code ?? 'invalid response'})`)
  return result.structuredContent
}

async function producerComment(itemId: string, body: string) {
  const write = (method: string, path: string, input: object) => fetch(origin + '/api/v2/' + path, {
    method, signal: AbortSignal.timeout(5000), redirect: 'error', body: JSON.stringify(input),
    headers: { authorization: `Bearer ${apiToken}`, 'content-type': 'application/json' },
  })
  const response = await write('POST', `items/${itemId}/comments`, { body, kind: 'production' })
  assert.equal(response.status, 200)
  assert.equal((await response.json()).comment.authorKind, 'producer')
  const denied = await write('PATCH', 'settings', { changes: { name: 'Недоступно' } })
  assert.equal(denied.status, 403)
  assert.equal((await denied.json()).code, 'FORBIDDEN')
}

function monitor(page: Page, errors: string[]) {
  page.setDefaultTimeout(5000)
  page.on('pageerror', e => errors.push(e.name))
  page.on('request', req => { if (!req.url().startsWith(origin + '/')) errors.push('Off-origin request') })
  page.on('response', r => { if (r.status() >= 400) errors.push(`${r.status()} ${new URL(r.url()).pathname}`) })
}

async function smokeInbox(page: Page, artifactId: string, sha256: string, errors: string[]) {
  const requests = origin + '/api/v2/assistant/requests'
  const health = async () => {
    const response = await page.request.get(requests + '/integration/status')
    assert.equal(response.status(), 200)
    const status = await response.json()
    assert.equal(status.queueEnabled, true)
    assert.equal(status.signalEnabled, false)
    return status
  }
  await page.goto(origin + '/?assistant=feed')
  await page.getByRole('button', { name: 'Диалог', exact: true }).click()
  const body = 'Пришли отчёт по публикации в PDF.'
  await page.getByLabel('Сообщение ассистенту').fill(body)
  const [sent] = await Promise.all([
    page.waitForResponse(r => r.url() === requests && r.request().method() === 'POST'),
    page.getByRole('button', { name: 'Отправить', exact: true }).click(),
  ])
  assert.equal(sent.status(), 201)
  const { request, action, signalState } = await sent.json()
  assert.equal(action, 'created')
  assert.equal(signalState, 'disabled')
  assert.equal(request.actorKind, 'owner')
  assert.equal(request.status, 'queued')
  assert.equal(request.clientRequestId, sent.request().postDataJSON().clientRequestId)
  const { id } = request
  const message = (device: Page) => device.locator(`[data-request-id="${id}"]`)
  const row = message(page)
  await row.locator('[data-status="queued"]').waitFor()
  assert.equal((await health()).queuedCount, 1)

  const queue = await tool('list_assistant_requests', { status: 'queued' }, producer)
  assert.equal(queue.requests[0].id, id)
  assert(!('body' in queue.requests[0]))
  const claim = await tool('claim_assistant_request', { requestId: id, claimKey: 'smoke:claim' }, producer)
  assert.equal(claim.action, 'claimed')
  assert.equal(claim.request.id, id)
  assert.equal(claim.request.status, 'in_progress')
  assert.equal((await tool('get_assistant_request', { id }, producer)).request.body, body)
  const progressText = 'Сверяю показатели публикации'
  const progress = await tool('update_assistant_request_progress', { id, leaseId: claim.leaseId,
    expectedRevision: claim.request.revision, idempotencyKey: 'smoke:progress', progressText }, producer)
  assert.equal(progress.action, 'updated')
  await row.locator('[data-status="in_progress"]').waitFor({ timeout: 8000 })
  await row.getByText(progressText, { exact: true }).waitFor({ timeout: 8000 })

  async function checkLayout(stage: string) {
    await page.evaluate(async () => { await document.fonts.ready })
    for (const width of [320, 390, 430, 860, 1440]) {
      await page.setViewportSize({ width, height: 844 })
      assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
        Array.from(document.querySelectorAll('article, form, [role=region]')).every(el => el.scrollWidth <= el.clientWidth + 1)),
        `Inbox ${stage} overflow at ${width}px`)
      if (process.argv.includes('--screenshots') && width === 390) await page.screenshot({ path: '.turbo/inbox.png' })
    }
  }
  await checkLayout('in progress')

  const answer = { id, leaseId: claim.leaseId, expectedRevision: progress.request.revision, idempotencyKey: 'smoke:resolve',
    status: 'completed', title: 'Отчёт готов', body: 'Показатели публикации — в приложенном PDF.',
    related: [{ kind: 'artifact', id: artifactId }] }
  const result = await tool('resolve_assistant_request', answer, producer)
  assert.equal(result.action, 'created')
  assert.equal(result.request.status, 'completed')
  assert.equal(result.request.responseEventId, result.event.id)
  assert.equal(result.request.artifacts.length, 1)
  assert.equal(result.request.artifacts[0].artifactId, artifactId)
  assert.equal(result.request.artifacts[0].sha256, sha256)
  const replay = await tool('resolve_assistant_request', answer, producer)
  assert.equal(replay.action, 'unchanged')
  assert.equal(replay.event.id, result.event.id)
  assert.equal(replay.request.revision, result.request.revision)
  assert.equal(replay.pushQueuedCount, 0)
  const { events } = await tool('list_assistant_events', { operationId: `request:${id}` }, producer)
  assert.equal(events.length, 1)
  assert.equal(events[0].id, result.event.id)
  const status = await health()
  assert.equal(status.queuedCount, 0)
  assert.equal(status.lastClaimedAt, claim.request.claimedAt)
  assert.equal(status.lastResponseAt, result.request.finishedAt)

  const file = `/api/v2/assistant/artifacts/${artifactId}/file`
  async function checkAnswer(device: Page) {
    const pair = message(device)
    await pair.locator('[data-status="completed"]').waitFor({ timeout: 8000 })
    await pair.getByText(body, { exact: true }).waitFor()
    await pair.getByText(answer.body, { exact: true }).waitFor()
    assert.equal(await pair.getByRole('link', { name: 'Просмотр' }).getAttribute('href'), file)
    const download = pair.getByRole('link', { name: 'Скачать' })
    assert.equal(await download.getAttribute('download'), 'Отчёт.pdf')
    const href = await download.getAttribute('href')
    assert.equal(href, file + '?download=true')
    return href
  }
  await checkAnswer(page)
  await checkLayout('completed')

  const second = await page.context().browser()!.newContext({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })
  try {
    const mobile = await second.newPage()
    monitor(mobile, errors)
    await mobile.goto(`${origin}/?assistant=${result.event.id}`)
    await mobile.getByLabel('Пароль').fill(password)
    await mobile.getByRole('button', { name: 'Войти', exact: true }).click()
    const sheet = mobile.getByRole('dialog')
    await sheet.getByText(answer.title, { exact: true }).waitFor()
    await sheet.getByText(body, { exact: true }).waitFor()
    await sheet.getByRole('button', { name: 'Отметить непрочитанным' }).waitFor()
    await sheet.getByRole('button', { name: 'Открыть диалог' }).click()
    const href = await checkAnswer(mobile)
    const attachment = await mobile.request.get(origin + href)
    assert.equal(attachment.status(), 200)
    assert.match(attachment.headers()['content-disposition'], /^attachment/)
    assert.equal(Bun.CryptoHasher.hash('sha256', await attachment.body(), 'hex'), sha256)
  } finally { await second.close() }
}

async function smoke(page: Page) {
  const errors: string[] = []
  monitor(page, errors)
  const button = (name: string) => page.getByRole('button', { name, exact: true })
  const click = (name: string) => button(name).click()
  const text = (value: string) => page.getByText(value, { exact: true })
  const select = (name: string, value: string) => page.getByRole('combobox', { name, exact: true }).selectOption(value)
  const dialog = page.getByRole('dialog')
  const field = (name: string) => dialog.getByLabel(name, { exact: true })
  const scriptField = dialog.getByRole('textbox', { name: 'Сценарий', exact: true })
  const expand = (title: string) => dialog.locator('summary').filter({ hasText: title }).click()
  const closed = () => dialog.waitFor({ state: 'detached' })
  async function layout(screen: string) {
    const width = page.viewportSize()!.width
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), `${screen} overflow at ${width}px`)
  }

  await page.goto(origin)
  await page.getByLabel('Пароль').fill(password).catch(() => { throw new Error('Cannot fill login password') })
  const [login] = await Promise.all([
    page.waitForResponse(r => r.url() === origin + '/api/session' && r.request().method() === 'POST'),
    click('Войти'),
  ])
  assert(login.request().postDataJSON().password === password, 'Unexpected login form value')
  assert.equal(login.status(), 200, 'Login')
  await page.locator('button[aria-current="date"]').waitFor({ timeout: 10000 })
  await button('Все идеи').waitFor()
  await page.evaluate(async () => { await document.fonts.ready })
  for (const width of [1440, 1130, 860, 768, 390, 320]) {
    await page.setViewportSize({ width, height: width === 1440 ? 980 : 844 })
    await layout('Calendar')
    if (process.argv.includes('--screenshots') && (width === 1440 || width === 390)) {
      await page.screenshot({ path: `.turbo/${width === 1440 ? 'desktop' : 'mobile'}.png`, fullPage: true })
    }
  }


  await page.setViewportSize({ width: 1440, height: 980 })
  await click('Настройки')
  await text('Продюсер MCP · Включён').waitFor()
  await text('Прямой REST V2 · Включён').waitFor()
  const blog = 'Блог из Chrome'
  const topic = 'Городские истории'
  await page.getByLabel('Название блога').fill(blog)
  if (await button('Вс').getAttribute('aria-pressed') !== 'true') await click('Вс')
  await click('Сохранить настройки')
  await text('Настройки сохранены').waitFor()
  assert.equal((await tool('get_blog_settings', {})).settings.name, blog)
  await click('Добавить направление')
  await page.getByLabel('Направление').fill(topic)
  await click('Сохранить')
  await page.getByRole('button', { name: /Городские истории/ }).waitFor()
  await layout('Settings')

  const title = 'Из браузера в MCP'
  const script = 'Пройти по набережной.\nПоказать мост.'
  const revised = script + '\nЗакат над рекой.'
  await click('Банк идей')
  await click('Новая идея')
  await field('Заголовок').fill(title)
  await click('Instagram')
  await select('Формат', 'reel')
  const [topicId] = await dialog.getByRole('combobox', { name: 'Направление' }).selectOption({ label: topic })
  await select('Приоритет', 'high')
  await select('Стадия производства', 'script')
  await expand('Сценарий')
  await scriptField.fill(script)
  await expand('Обратная связь')
  await select('Решение', 'approved')
  await click('Сохранить')
  await closed()
  const card = page.getByRole('article').filter({ has: text(title) })
  await card.getByText('Приоритет: Высокий').waitFor()
  await card.getByText(topic).waitFor()
  await click('Фильтры')
  await select('Приоритет', 'low')
  await text('Карточек не найдено').waitFor()
  await select('Приоритет', 'high')
  await select('Направление', topicId)
  await card.getByText('Одобрено').waitFor()
  assert.equal(await page.getByRole('article').count(), 1)
  await click('Сбросить фильтры')
  await click('Производство')
  await click('Без даты')
  const lane = (stage: string) => page.locator(`[data-stage="${stage}"]`).getByRole('article', { name: title })
  await lane('script').getByRole('button', { name: 'Следующий этап' }).click()
  await lane('shooting').waitFor()
  await layout('Production')

  const { items } = await tool('list_items_v2', { search: title, topicId, productionStage: 'shooting' })
  assert.equal(items.length, 1)
  const id = items[0].id
  const feedback = 'Снять крупный план'
  const reply = 'Добавлю в финал'
  await producerComment(id, feedback)
  await page.setViewportSize({ width: 390, height: 844 })
  await lane('shooting').getByText(title).click()
  await expand('Сценарий')
  assert.equal(await scriptField.inputValue(), script)
  await scriptField.fill(revised)
  await expand('Обратная связь')
  await dialog.getByText(feedback).waitFor()
  await dialog.getByText('Продюсер · Производство').waitFor()
  await field('Комментарий').fill(reply)
  await click('Добавить комментарий')
  await dialog.locator('article').getByText(reply).waitFor()
  assert.equal(await scriptField.inputValue(), revised)
  await layout('Editor')
  await click('Сохранить')
  await closed()
  const detail = await tool('get_item_v2', { id })
  assert.equal(detail.item.script, revised)
  assert.equal(detail.item.format, 'reel')
  assert.equal(detail.item.priority, 'high')
  assert.equal(detail.comments.find((c: { body: string }) => c.body === reply)?.authorKind, 'owner')

  // Pick a Sunday beyond the demo month so the rest-day warning is deterministic.
  const sunday = new Date()
  sunday.setUTCDate(sunday.getUTCDate() + 42 - sunday.getUTCDay())
  const date = sunday.toISOString().slice(0, 10)
  await page.setViewportSize({ width: 320, height: 844 })
  await click('Банк идей')
  await text(title).click()
  await click('Назначить дату публикации')
  await field('Дата').fill(date)
  await field('Время').fill('13:47')
  await dialog.getByRole('button', { name: 'Запланировать', exact: true }).click()
  await dialog.getByRole('alert').getByText('По настройкам блога это день отдыха.').waitFor()
  await click('Всё равно сохранить')
  await closed()
  await click('Список')
  await text(title).waitFor()
  await layout('Agenda')
  const publications = await tool('list_publications', {})
  const post = publications.items.find((item: { id: string }) => item.id === id)
  assert.equal(post?.title, title)
  assert.equal(post.date, date)
  assert.equal(post.time, '13:47')
  assert.equal(post.status, 'planned')
  const idea = 'Идея из MCP'
  assert.equal((await tool('create_idea', { title: idea, channel: 'blog' })).item.title, idea)
  await page.reload()
  await click('Банк идей')
  await text(idea).waitFor()
  await layout('Ideas')

  const media = 'Река на закате'
  const experiment = 'Вопрос в начале ролика'
  const captured = Date.now() - 60000
  const { item } = await tool('upsert_published_media', {
    platform: 'instagram', accountId: '9201', mediaId: '8302', permalink: 'https://www.instagram.com/reel/PeroSmoke/',
    format: 'reel', title: media, publishedAt: new Date(captured - 86400000).toISOString(),
  }, producer)
  const { snapshot } = await tool('upsert_publication_snapshot', {
    itemId: item.id, source: 'manual', capturedAt: new Date(captured).toISOString(), views: 825, saves: 33, likes: 0,
  }, producer)
  assert.equal(snapshot.checkpoint, 'h24')
  const plan = await tool('create_experiment', {
    title: experiment, hypothesis: 'Вопрос увеличит просмотры', targetMetric: 'views', targetCheckpoint: 'h24',
    comparisonRule: 'По три ролика на вариант', successCondition: 'Рост на 10%',
  }, producer)
  await tool('link_experiment_item', { experimentId: plan.experiment.id, itemId: item.id, variant: 'test' }, producer)
  await click('Эксперименты')
  await select('Состояние эксперимента', 'draft')
  await text(experiment).click()
  const linked = page.getByRole('article').filter({ has: text(media) })
  await linked.getByText('Тест', { exact: true }).waitFor()
  await linked.getByText('825').waitFor()
  await layout('Experiment')
  await click('Изменить связь')
  await page.getByLabel('Заметка к связи').fill('Первый ролик')
  await click('Сохранить связь')
  await linked.getByText('Первый ролик').waitFor()
  assert.equal((await tool('get_experiment', { id: plan.experiment.id })).links[0].note, 'Первый ролик')

  await page.setViewportSize({ width: 1440, height: 980 })
  await click('Аналитика')
  const report = page.getByRole('region', { name: 'Параметры отчёта' })
  await report.getByLabel('С даты').fill(item.date)
  await report.getByLabel('По дату').fill(item.date)
  await report.getByRole('combobox', { name: 'Источник' }).selectOption('manual')
  await select('Срез', 'h24')
  await select('Эксперимент', 'draft')
  await text('Замеров: 1 из 1 · Отсутствует: 0').waitFor()
  const row = page.getByRole('article').filter({ has: page.getByRole('heading', { name: media }) })
  const reading = (name: string) => row.locator('dl > div').filter({ has: text(name) }).locator('dd')
  assert.equal(await reading('Просмотры').innerText(), '825')
  assert.equal(await reading('Лайки').innerText(), '0')
  assert.equal(await reading('Охват').innerText(), '—')
  await layout('Analytics')
  await page.setViewportSize({ width: 390, height: 844 })
  await page.getByLabel('Доли от просмотров').check()
  await row.getByText(/Сохранения \/ просмотры: 33 \/ 825 \(4 %\)/).waitFor()
  await row.getByRole('button', { name: 'История и новый замер' }).click()
  await row.getByRole('region', { name: 'Замеры публикации' }).getByText('825').waitFor()
  await layout('Measurement history')
  const manifest = await (await page.request.get(origin + '/manifest.webmanifest')).json()
  assert.equal(manifest.display, 'standalone')
  for (const icon of manifest.icons) {
    const png = await (await page.request.get(origin + icon.src)).body()
    assert.equal(`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`, icon.sizes)
  }
  await page.evaluate(async () => { await navigator.serviceWorker.ready })
  const reportPage = await page.context().newPage()
  await reportPage.setContent('<meta charset="utf-8"><h1>Проверка отчёта</h1>' +
    Array.from({ length: 180 }, (_, i) => `<p>Тестовая строка ${i + 1}</p>`).join(''))
  const pdf = await reportPage.pdf({ format: 'A4' })
  await reportPage.close()
  const sha256 = Bun.CryptoHasher.hash('sha256', pdf, 'hex')
  const { uploadId } = await tool('begin_assistant_artifact', { fileName: 'Отчёт.pdf', mimeType: 'application/pdf',
    sizeBytes: pdf.length, sha256, idempotencyKey: 'fixture' }, producer)
  const indices: number[] = []
  for (let offset = 0; offset < pdf.length; offset += 8192) {
    const bytes = pdf.subarray(offset, offset + 8192)
    const chunk = { uploadId, index: indices.length, base64: bytes.toString('base64'), chunkSha256: Bun.CryptoHasher.hash('sha256', bytes, 'hex') }
    await tool('upload_assistant_artifact_chunk', chunk, producer)
    if (!offset) assert.equal((await tool('upload_assistant_artifact_chunk', chunk, producer)).action, 'unchanged')
    indices.push(chunk.index)
  }
  assert(indices.length > 1)
  assert.deepEqual((await tool('get_assistant_artifact_upload', { uploadId }, producer)).receivedIndices, indices)
  const { artifactId } = await tool('complete_assistant_artifact', { uploadId }, producer)
  const eventInput = { category: 'analysis', status: 'partial', title: 'Отчёт с вложением', body: 'Доступны не все показатели.',
    idempotencyKey: 'smoke:analysis', related: [{ kind: 'artifact', id: artifactId }, { kind: 'item', id: item.id, label: 'Перейти к публикации' }] }
  const { event } = await tool('create_assistant_event', eventInput, producer)
  assert.equal((await tool('create_assistant_event', eventInput, producer)).action, 'unchanged')
  await click('Ассистент')
  await text(eventInput.title).waitFor()
  for (const width of [375, 393, 402, 440, 860, 1440]) {
    await page.setViewportSize({ width, height: 875 })
    await layout('Assistant')
    if (process.argv.includes('--screenshots') && width === 402) await page.screenshot({ path: '.turbo/assistant.png' })
  }
  await text('Уведомления').click()
  await text('Как установить «Перо»').waitFor()
  const [preferences] = await Promise.all([
    page.waitForResponse(r => r.url().endsWith('/assistant/notification-settings') && r.request().method() === 'PATCH'),
    page.getByRole('switch', { name: 'Промежуточные этапы' }).click(),
  ])
  assert.equal((await preferences.json()).settings.progress, true)
  await page.getByRole('switch', { name: 'Промежуточные этапы', checked: true, disabled: false }).waitFor()
  await click('Профиль')
  await click('Выйти')
  await button('Войти').waitFor()
  const file = `${origin}/api/v2/assistant/artifacts/${artifactId}/file`
  assert.equal((await fetch(file)).status, 401)
  assert.equal((await fetch(file, { headers: { authorization: `Bearer ${apiToken}` } })).status, 403)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto(`${origin}/?assistant=${event.id}`)
  await page.getByLabel('Пароль').fill(password)
  await click('Войти')
  await dialog.getByText(eventInput.title).waitFor()
  await dialog.getByRole('button', { name: 'Отметить непрочитанным' }).waitFor()
  assert((await tool('get_assistant_event', { id: event.id }, producer)).event.readAt)
  assert.equal((await tool('list_assistant_events', { unread: true }, producer)).unreadCount, 0)
  const preview = await page.request.get(file)
  assert.match(preview.headers()['content-disposition'], /^inline/)
  assert.equal(preview.headers()['content-type'], 'application/pdf')
  assert.equal(preview.headers()['x-content-type-options'], 'nosniff')
  assert.equal(Bun.CryptoHasher.hash('sha256', await preview.body(), 'hex'), sha256)
  const download = await page.request.get(file + '?download=true')
  assert.equal(download.headers()['cache-control'], 'no-store')
  assert.match(download.headers()['content-disposition'], /^attachment/)
  assert.equal(Bun.CryptoHasher.hash('sha256', await download.body(), 'hex'), sha256)
  assert.deepEqual(await page.evaluate(() => caches.keys()), [])
  await dialog.getByRole('button', { name: 'Перейти к публикации' }).click()
  await page.waitForFunction(title => Array.from(document.querySelectorAll('dialog input,dialog textarea')).some(el => (el as HTMLInputElement).value === title), media)
  await page.goto(origin + '/api/docs')
  await page.locator('.swagger-ui .opblock').first().waitFor({ timeout: 10000 })
  assert.equal(await page.locator('.swagger-ui .opblock').count(), 45)
  await smokeInbox(page, artifactId, sha256, errors)
  assert.deepEqual(errors, [])
}

const servers: ReturnType<typeof start>[] = []
try {
  servers.push(start('apps/api/dist/index.js', { API_PORT: apiPort, DATABASE_PATH: ':memory:', DEMO_DATA: reviewing ? 'false' : 'true' }))
  servers.push(start('apps/web/server/index.ts', {
    API_URL: api, WEB_PORT: webPort, PUBLIC_ORIGIN: origin, APP_PASSWORD: password,
    MCP_TOKEN: token, MCP_PRODUCER_TOKEN: producer, API_TOKEN: apiToken,
  }))
  await Promise.all([ready(api, servers[0]), ready(origin, servers[1])])
  const browser = await chromium.launch({ channel: 'chrome', timeout: 15000, env: { ...process.env, ...noSignals } })
  try {
    const context = await browser.newContext({ viewport: { width: 1440, height: 980 } })
    const page = await context.newPage()
    const timer = setTimeout(() => void page.close(), 65000)
    try {
      if (reviewing) {
        const login = await page.request.post(origin + '/api/session', { headers: { Origin: origin, 'X-Pero': '1' }, data: { password } })
        assert.equal(login.status(), 200)
        const errors: string[] = []
        page.on('pageerror', e => errors.push(e.message))
        await smokeReview(page, origin, process.argv.includes('--screenshots'))
        assert.deepEqual(errors, [])
      } else await smoke(page)
    } finally { clearTimeout(timer) }
  } finally { await browser.close() }
} finally {
  for (const server of servers) server.kill('SIGKILL')
  await Promise.all(servers.map(server => server.exited))
}
console.log(reviewing ? 'Chrome: idea review, touch, keyboard, undo, retries and conflicts OK' : 'Chrome: responsive V1 roundtrip, V2 planning, comments, production, settings, experiments, analytics, producer access, PWA, Assistant deep link, private PDF and V4 inbox across two contexts OK')
