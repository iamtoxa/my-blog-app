import { strict as assert } from 'node:assert'
import type { APIResponse, CDPSession, Locator, Page, Request } from 'playwright-core'
import type { Card, ItemComment, ReviewAction, ReviewMode, ReviewPage, ReviewResult } from './packages/shared/src/index'

const directions = [
  ['reject', 'ArrowLeft', -140, 0], ['approve', 'ArrowRight', 140, 0],
  ['work', 'ArrowUp', 0, -140], ['defer', 'ArrowDown', 0, 140],
] as const
const decisions = { reject: 'rejected', approve: 'approved', work: 'approved', defer: 'deferred' }
const article = 'article[data-review-id]'
const grip = (page: Page) => page.locator(`${article} [data-review-grip]`)
const button = (page: Page, name: string) => page.getByRole('button', { name, exact: true })

async function center(target: Locator) {
  await target.scrollIntoViewIfNeeded()
  const box = await target.boundingBox()
  assert(box, 'Missing gesture target')
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 }
}

async function drag(page: Page, dx: number, dy: number, target = grip(page)) {
  const { x, y } = await center(target)
  await page.mouse.move(x, y)
  await page.mouse.down()
  try { await page.mouse.move(x + dx, y + dy, { steps: 6 }) }
  finally { await page.mouse.up() }
}

async function touch(page: Page, cdp: CDPSession, dx: number, dy: number, cancel = false) {
  const { x, y } = await center(grip(page))
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  for (let i = 1; i <= 6; i++) {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: x + dx * i / 6, y: y + dy * i / 6 }] })
  }
  await cdp.send('Input.dispatchTouchEvent', { type: cancel ? 'touchCancel' : 'touchEnd', touchPoints: [] })
}

async function layout(page: Page, screenshots: boolean) {
  await page.evaluate(async () => { await document.fonts.ready })
  for (const width of [320, 375, 390, 430, 768, 860, 1130, 1440]) {
    await page.setViewportSize({ width, height: width === 1440 ? 980 : 844 })
    const fits = await page.locator(article).evaluate(card => {
      const buttons = Array.from(card.querySelectorAll('button[data-action]'))
      return document.documentElement.scrollWidth <= innerWidth && card.scrollWidth <= card.clientWidth + 1 &&
        buttons.length === 4 && buttons.every(el => {
          const box = el.getBoundingClientRect()
          return box.left >= 0 && box.right <= innerWidth && box.width >= 44 && box.height >= 44 &&
            el.scrollWidth <= el.clientWidth + 1 && el.scrollHeight <= el.clientHeight + 1
        })
    })
    assert(fits, `Review overflow or clipped actions at ${width}px`)
    if (screenshots && width === 390) await page.screenshot({ path: '.turbo/review.png', fullPage: true })
  }
}

async function submitted(page: Page, url: string, trigger: () => Promise<void>, status = 200) {
  const [response] = await Promise.all([
    page.waitForResponse(r => r.url() === url && r.request().method() === 'POST'), trigger(),
  ])
  assert.equal(response.status(), status, url)
  return response
}

export async function smokeReview(page: Page, origin: string, screenshots: boolean) {
  const local = new URL(origin)
  assert(local.hostname === '127.0.0.1' && local.protocol === 'http:' && local.port && local.origin === origin,
    'Review smoke requires the loopback smoke server')
  const base = origin + '/api/v2/items'
  const review = (id: string) => `${base}/${id}/review`
  const url = origin + '/?ideas=review'
  const options = { headers: { 'X-Pero': '1', Origin: origin, 'Content-Type': 'application/json' }, maxRedirects: 0, failOnStatusCode: true }
  const queue = async (mode: ReviewMode = 'new'): Promise<ReviewPage> =>
    (await page.request.get(`${base}/review?mode=${mode}&limit=10`, options)).json()
  const detail = async (id: string): Promise<{ item: Card; comments: ItemComment[] }> =>
    (await page.request.get(`${base}/${id}`, options)).json()

  // This scenario runs on a separate, unseeded :memory: database.
  const seed = await queue()
  assert(!seed.remainingCount && !seed.deferredCount, 'Review smoke requires an empty queue')

  const browser = page.context().browser()
  const mobile = browser?.browserType().name() === 'chromium'
  const count = 11 + (mobile ? directions.length : 0)
  const run = crypto.randomUUID().slice(0, 8)
  const ids = new Set<string>()
  for (let i = 1; i <= count; i++) {
    const response = await page.request.post(base, { ...options, data: {
      title: `Пешком вдоль реки: маршрут №${i}`, channel: 'instagram', format: 'reel', priority: 'urgent', decision: 'new',
      hook: 'С чего начать прогулку?', premise: 'Три тихих места у воды, куда можно дойти после работы.',
      notes: 'Маршрут вдоль реки', script: 'Кадр с набережной.\n'.repeat(40),
      references: [{ label: 'Карта маршрута', url, kind: 'source' }],
      idempotencyKey: crypto.randomUUID(),
    } })
    const { item, created } = await response.json()
    assert(created && item.priority === 'urgent')
    ids.add(item.id)
  }
  assert.equal(ids.size, count)

  let session = await queue()
  assert.equal(session.remainingCount, count)
  async function current(device: Page) {
    const item = session.items[0]
    assert(item && ids.has(item.id), 'Expected a card created by this smoke run')
    await device.locator(`${article}[data-review-id="${item.id}"]:not([inert])`).waitFor()
    return item
  }
  async function open(device: Page) {
    device.setDefaultTimeout(5000)
    await device.goto(url)
    await current(device)
    assert.equal(new URL(device.url()).searchParams.get('ideas'), 'review')
    const hint = button(device, 'Скрыть подсказку')
    if (await hint.isVisible()) await hint.click()
  }
  async function decide(device: Page, action: ReviewAction, trigger: () => Promise<void>,
    mode: ReviewMode = 'new', retry = false) {
    const before = session.items[0]
    assert(ids.has(before.id))
    const response = await submitted(device, review(before.id), trigger)
    const input = response.request().postDataJSON()
    assert.equal(input.action, action)
    assert.equal(input.expectedRevision, before.revision)
    assert(input.idempotencyKey)
    const result: ReviewResult = await response.json()
    assert.equal(result.action, retry ? 'unchanged' : 'applied')
    const { item } = result
    assert.equal(item.id, before.id)
    assert.equal(item.revision, before.revision + 1)
    assert.equal(item.decision, decisions[action])
    assert.equal(item.productionStage, action === 'work' ? 'script' : before.productionStage)
    assert(item.status === 'draft' && !item.archivedAt && !item.date && !item.time && !item.publishedAt)
    const after = await queue(mode)
    assert.equal(after.remainingCount, session.remainingCount - 1)
    assert.equal(after.deferredCount, session.deferredCount + (mode === 'deferred' ? -1 : Number(action === 'defer')))
    assert.equal(after.items[0]?.id, session.items[1]?.id)
    session = after
    if (after.remainingCount) await current(device)
    else await device.locator(article).waitFor({ state: 'hidden' })
    return { result, input }
  }

  if (browser && mobile) {
    const context = await browser.newContext({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 844 } })
    try {
      await context.addCookies(await page.context().cookies(origin))
      const phone = await context.newPage()
      const cdp = await context.newCDPSession(phone)
      await open(phone)
      await touch(phone, cdp, 140, 0, true)
      await current(phone)
      assert.deepEqual(await queue(), session, 'pointercancel changed the queue')
      for (const [action, , dx, dy] of directions) await decide(phone, action, () => touch(phone, cdp, dx, dy))
    } finally { await context.close() }
  }

  await page.goto(origin)
  await button(page, 'Банк идей').click()
  await button(page, 'Разбор').click()
  await current(page)
  assert.equal(page.url(), url)
  await page.goBack()
  await button(page, 'Новая идея').waitFor()
  await page.goForward()
  await current(page)
  if (await button(page, 'Скрыть подсказку').isVisible()) await button(page, 'Скрыть подсказку').click()
  const card = page.locator(article)
  const rating = card.locator('input[type=range][aria-label="Моя оценка"]')
  const comment = card.locator('textarea[aria-label="Комментарий к идее"]')
  const actionButton = (action: ReviewAction) => card.locator(`button[data-action="${action}"]`)
  const click = (name: string) => button(page, name).click()
  const checkDraft = async (body: string) => {
    assert.equal(await comment.inputValue(), body)
    assert.equal(await rating.inputValue(), '9')
  }
  async function draft(body: string) {
    await rating.press('End')
    await rating.press('ArrowLeft')
    await comment.fill(body)
    await comment.press('ArrowUp')
    await comment.blur()
    await checkDraft(body)
  }
  await layout(page, screenshots)
  await page.locator('[aria-live="polite"]').first().waitFor({ state: 'attached' })
  const first = session.items[0]
  const feedback = `Уточнить маршрут ${run}`
  await drag(page, 25, 0)
  await drag(page, 140, 140)
  await drag(page, 140, 0, rating)
  await drag(page, 140, 0, comment)
  await draft(feedback)
  await page.context().setOffline(true)
  try {
    await page.getByText('Нет сети. Черновик', { exact: false }).waitFor()
    assert(await actionButton('approve').isDisabled())
    await comment.fill(feedback + '…')
    await comment.blur()
    await drag(page, 140, 0)
  } finally { await page.context().setOffline(false) }
  await page.getByText('Нет сети. Черновик', { exact: false }).waitFor({ state: 'hidden' })
  await checkDraft(feedback + '…')
  await comment.fill(feedback)
  await click('Подробнее')
  const details = card.locator('[data-review-details]')
  const notes = details.getByText('Маршрут вдоль реки', { exact: true })
  await notes.selectText()
  await drag(page, 140, 0)
  await page.evaluate(() => getSelection()?.removeAllRanges())
  await details.hover()
  await page.mouse.wheel(0, 180)
  await page.waitForFunction(() => (document.querySelector('[data-review-details]')?.scrollTop ?? 0) > 0)
  await drag(page, 0, -140, details.getByRole('link', { name: 'Карта маршрута' }))
  await click('Свернуть')
  await checkDraft(feedback)
  assert.deepEqual(await queue(), session, 'Invalid gesture or editor input changed the queue')
  await card.focus()
  const { result: rejected } = await decide(page, 'reject', () => drag(page, -140, 0))
  assert.equal(rejected.item.authorRating, 9)
  assert.equal(rejected.item.decisionReason, feedback)
  const { comments } = await detail(first.id)
  assert.equal(comments.length, 1)
  assert(comments[0].id === rejected.commentId && comments[0].kind === 'feedback' &&
    comments[0].authorKind === 'owner' && comments[0].body === feedback)
  assert.equal(await comment.inputValue(), '')

  const undo = await submitted(page, `${review(first.id)}/${rejected.reviewId}/undo`, () => click('Отменить последнее'))
  const undone: ReviewResult = await undo.json()
  assert.equal(undone.action, 'undone')
  assert.equal(undone.item.decision, first.decision)
  assert.equal(undone.item.authorRating, first.authorRating)
  assert.equal(undone.item.decisionReason, first.decisionReason)
  assert((await detail(first.id)).comments.some(c => c.id === rejected.commentId && c.withdrawnAt))
  session = await queue()
  assert.equal((await current(page)).id, first.id)
  await checkDraft(feedback)
  await comment.focus()
  await page.keyboard.press('Tab')
  assert(await actionButton('reject').evaluate(el => el === document.activeElement))
  await decide(page, 'reject', () => page.keyboard.press('Enter'))
  for (const [action, , dx, dy] of directions.slice(1)) await decide(page, action, () => drag(page, dx, dy))

  await page.emulateMedia({ reducedMotion: 'reduce' })
  await page.reload()
  await current(page)
  assert.equal(new URL(page.url()).searchParams.get('ideas'), 'review')
  assert(await card.evaluate(el => matchMedia('(prefers-reduced-motion: reduce)').matches &&
    getComputedStyle(el).transitionDuration.split(',').every(t => parseFloat(t) <= (t.endsWith('ms') ? 1 : 0.001))),
  'Review card still animates with reduced motion')
  for (const [action, key] of directions) await decide(page, action, () => card.press(key))

  const pending = session.items[0]
  const message = `Один отзыв ${run}`
  await draft(message)
  let committed!: APIResponse
  await page.route(review(pending.id), async route => {
    try { committed = await route.fetch({ maxRedirects: 0 }) }
    finally { await route.abort('failed') }
  }, { times: 1 })
  const [lost] = await Promise.all([
    page.waitForRequest(r => r.url() === review(pending.id) && r.method() === 'POST'),
    actionButton('approve').click(),
  ])
  await button(page, 'Повторить отправку').waitFor()
  assert.equal(committed.status(), 200)
  const original: ReviewResult = await committed.json()
  assert.equal(original.action, 'applied')
  await checkDraft(message)
  const replay = await decide(page, 'approve', () => click('Повторить отправку'), 'new', true)
  assert.deepEqual(replay.input, lost.postDataJSON())
  assert.deepEqual(replay.result, { ...original, action: 'unchanged' })
  const saved = await detail(pending.id)
  assert.equal(saved.comments.length, 1)
  assert.equal(saved.comments[0].body, message)
  assert.equal(saved.item.authorRating, 9)

  const stale = session.items[0]
  const note = `Новая версия ${run}`
  await draft(note)
  const title = `${stale.title} · изменено`
  const patch = await page.request.patch(`${base}/${stale.id}`, { ...options,
    data: { expectedRevision: stale.revision, changes: { title, decision: 'develop' } } })
  const { item: edited } = await patch.json()
  const conflict = await submitted(page, review(stale.id), () => actionButton('work').click(), 409)
  assert.equal(conflict.request().postDataJSON().expectedRevision, stale.revision)
  assert.equal((await conflict.json()).currentRevision, edited.revision)
  await button(page, 'Обновить карточку').waitFor()
  await checkDraft(note)
  const unchanged = await detail(stale.id)
  assert.deepEqual(unchanged.item, edited)
  assert.equal(unchanged.comments.length, 0)
  await click('Обновить карточку')
  await card.getByText(title, { exact: true }).waitFor()
  await checkDraft(note)

  const external = await page.request.patch(`${base}/${stale.id}`, { ...options,
    data: { expectedRevision: edited.revision, changes: { notes: 'Уточнение с другого устройства' } } })
  const { item: latest } = await external.json()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await button(page, 'Пропустить').waitFor()
  assert(await actionButton('work').isDisabled())
  await checkDraft(note)
  await click('Пропустить')
  await page.locator(`${article}[data-review-id="${session.items[1].id}"]`).waitFor()
  assert.deepEqual((await detail(stale.id)).item, latest)
  await click('Все идеи')
  await click('Разбор')
  session = await queue()
  await current(page)
  await checkDraft(note)
  const { result: resolved } = await decide(page, 'work', () => actionButton('work').click())
  assert.equal(resolved.item.title, title)
  assert.equal(resolved.item.decisionReason, note)
  assert.equal(resolved.item.authorRating, 9)

  assert.equal(session.remainingCount, 1)
  const empty = page.getByText('Всё разобрано', { exact: true })
  const last = review(session.items[0].id)
  let posts = 0
  const countPosts = (request: Request) => {
    if (request.method() === 'POST' && request.url() === last) posts++
  }
  page.on('request', countPosts)
  try {
    await decide(page, 'defer', () => actionButton('defer').dblclick())
    await empty.waitFor()
    assert.equal(posts, 1, 'Double click sent multiple decisions')
  } finally { page.off('request', countPosts) }
  await page.reload()
  await empty.waitFor()
  assert.equal(await card.count(), 0)
  const deferred = await queue('deferred')
  assert.equal(deferred.remainingCount, session.deferredCount)
  assert(deferred.remainingCount > 0)
  session = deferred
  await click('Разобрать отложенные')
  const again = await current(page)
  const deferredAgain = await submitted(page, review(again.id), () => actionButton('defer').click())
  const repeat: ReviewResult = await deferredAgain.json()
  await page.locator(`${article}[data-review-id="${session.items[1].id}"]`).waitFor()
  assert.equal((await queue('deferred')).remainingCount, session.remainingCount)
  await submitted(page, `${review(again.id)}/${repeat.reviewId}/undo`, () => click('Отменить последнее'))
  session = await queue('deferred')
  await current(page)
  while (session.remainingCount) await decide(page, 'approve', () => actionButton('approve').click(), 'deferred')
  const final = await queue()
  assert.equal(final.remainingCount, 0)
  assert.equal(final.deferredCount, 0)
  await click('Все идеи')
  await click('Производство')
  await click('Без даты')
  await page.locator('[data-stage="script"]').getByRole('article', { name: resolved.item.title, exact: true }).waitFor()
}
