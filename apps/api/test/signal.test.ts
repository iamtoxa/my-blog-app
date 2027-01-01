import { afterEach, beforeEach, expect, test } from 'bun:test'
import { Database } from 'bun:sqlite'
import { enqueueSignal, initSignals, resignal, signalHealth, signalInfo, supersedeSignals } from '../src/signal'
import { signalConfig, type SignalIO } from '../src/signal-transport'
import { runSignalOnce, scheduleSignals, wakeSignals } from '../src/signal-worker'

const env = {
  NODE_ENV: 'production', ASSISTANT_SIGNAL_ENABLED: 'true', ASSISTANT_SIGNAL_REPO: 'iamtoxa/my-blog-app-signal',
  ASSISTANT_SIGNAL_PR_NUMBER: '37', ASSISTANT_SIGNAL_API_VERSION: '2022-11-28', ASSISTANT_SIGNAL_GITHUB_TOKEN: 'github_pat_mock',
}
const config = signalConfig(env)!
const repository = { id: 821, full_name: env.ASSISTANT_SIGNAL_REPO, private: true, visibility: 'private' }
const pr = { number: 37, state: 'open', merged: false, title: 'PERO_SIGNAL_CHANNEL_V1', comments: 0,
  base: { ref: 'main', repo: repository }, head: { ref: 'wake', repo: repository } }
const root = 'https://8.8.8.8/repos/iamtoxa/my-blog-app-signal'
const comments = '/issues/37/comments'
const privateText = 'owner@email.invalid https://not-github.invalid/?key=private'
type Call = { url: string; options: BunFetchRequestInit }
type Row = { state: string; attemptCount: number; nextAttemptAt: number; leaseExpiresAt: number | null;
  safeErrorCode: string | null; commentId: number | null; wakeId: string; id: string }
let db: Database
let now: number
let calls: Call[]
let io: SignalIO
let respond: (path: string, method: string) => Response | Promise<Response>

function standard(path: string, method: string) {
  if (method === 'GET' && path === '') return Response.json(repository)
  if (method === 'GET' && path === '/pulls/37') return Response.json(pr)
  if (method === 'GET' && path.startsWith(comments + '?')) return Response.json([])
  if (method === 'POST' && path === comments) return Response.json({ id: 781 }, { status: 201 })
  throw new Error('unexpected request')
}
function open(bytes?: Uint8Array) {
  db = bytes ? Database.deserialize(bytes) : new Database(':memory:', { strict: true })
  db.run('PRAGMA foreign_keys=ON')
  db.transaction(() => {
    db.run(`CREATE TABLE IF NOT EXISTS assistant_requests(id TEXT PRIMARY KEY,status TEXT,sequence INTEGER,createdAt TEXT)`)
    initSignals(db)
  }).immediate()
}
function restart() {
  const bytes = db.serialize()
  db.close()
  open(bytes)
}
beforeEach(() => {
  open()
  now = Date.now() + 1000
  calls = []
  respond = standard
  io = {
    resolve: async host => host === 'api.github.com' ? ['8.8.8.8'] : [],
    fetch: async (url, options) => {
      calls.push({ url, options })
      return respond(url.slice(root.length), options.method!)
    },
  }
})
afterEach(() => db.close())

function create(id = 'request') {
  db.transaction(() => {
    db.query(`INSERT INTO assistant_requests VALUES(?,'queued',(SELECT count(*)+1 FROM assistant_requests),?)`)
      .run(id, new Date().toISOString())
    enqueueSignal(db, id)
  }).immediate()
}
function row(id = 'request') {
  return db.query<Row, [string]>('SELECT * FROM assistant_signals WHERE requestId=? ORDER BY rowid DESC LIMIT 1').get(id)!
}
function channel() {
  return db.query<{ degradedReason: string | null; lastAcceptedAt: string | null }, []>(
    'SELECT degradedReason,lastAcceptedAt FROM assistant_signal_channel').get()!
}
function run(probe = false) { return runSignalOnce(db, () => config, io, () => now, probe) }
function posts() { return calls.filter(c => c.options.method === 'POST') }
function again() { db.transaction(() => resignal(db, 'request')).immediate() }
function cancel(id: string) {
  db.transaction(() => {
    db.query(`UPDATE assistant_requests SET status='cancelled' WHERE id=?`).run(id)
    supersedeSignals(db, id)
  }).immediate()
}

test('only explicit production settings for the approved repo, PR and restricted token enable signals', () => {
  expect(config).toEqual({ token: env.ASSISTANT_SIGNAL_GITHUB_TOKEN, version: '2022-11-28', pr: 37, timeout: 8000 })
  expect(signalConfig({})).toBeNull()
  for (const key of Object.keys(env)) expect(signalConfig({ ...env, [key]: undefined })).toBeNull()
  for (const invalid of [{ NODE_ENV: 'test' }, { NODE_ENV: 'staging' }, { LOCAL_DEV: 'true' },
    { ASSISTANT_SIGNAL_ENABLED: '1' }, { ASSISTANT_SIGNAL_REPO: 'iamtoxa/my-blog-app' },
    { ASSISTANT_SIGNAL_REPO: env.ASSISTANT_SIGNAL_REPO + '/../../other' }, { ASSISTANT_SIGNAL_PR_NUMBER: '0' },
    { ASSISTANT_SIGNAL_PR_NUMBER: '5/../../other' }, { ASSISTANT_SIGNAL_PR_NUMBER: '1e2' },
    { ASSISTANT_SIGNAL_GITHUB_TOKEN: 'ghp_classic' }, { ASSISTANT_SIGNAL_GITHUB_TOKEN: 'github_pat_x\r\nInjected: y' },
    { ASSISTANT_SIGNAL_API_VERSION: 'foo' }, { ASSISTANT_SIGNAL_TIMEOUT_MS: '60000' }]) {
    expect(signalConfig({ ...env, ...invalid })).toBeNull()
  }
})

test('migration is additive and repeatable; the outbox follows rollback and cannot send before commit', async () => {
  let premature: Promise<boolean> | undefined
  expect(() => db.transaction(() => {
    create()
    premature = run()
    throw new Error('rollback')
  }).immediate()).toThrow('rollback')
  expect(await premature).toBe(false)
  expect(await run()).toBe(false)
  expect(calls).toHaveLength(0)
  create()
  enqueueSignal(db, 'request')
  initSignals(db)
  expect(db.query('SELECT id FROM assistant_signals').all()).toHaveLength(1)
  expect(db.query('PRAGMA foreign_key_check').all()).toEqual([])
  expect(row().state).toBe('pending')
  expect(signalInfo(db, 'request')).toEqual({ signalState: 'disabled', signalAcceptedAt: null, signalErrorCode: null })
  expect(signalHealth(db).signalEnabled).toBe(false)
})

test('burst after restart: one pinned POST with a random UUID, never request data, no implicit claim', async () => {
  create(privateText)
  create('another')
  restart()
  expect(await run()).toBe(true)
  expect(await run()).toBe(false)
  expect(calls.map(c => c.url)).toEqual([root, root + '/pulls/37', root + comments])
  for (const { options } of calls) {
    expect(options).toMatchObject({ proxy: false, redirect: 'error', tls: { serverName: 'api.github.com', rejectUnauthorized: true },
      headers: { Host: 'api.github.com', Authorization: 'Bearer github_pat_mock', Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28' } })
    expect(options.signal).toBeInstanceOf(AbortSignal)
    if (options.method === 'GET') expect(options.body).toBeUndefined()
  }
  expect(posts()).toHaveLength(1)
  const wake = row(privateText).wakeId
  expect(wake).toMatch(/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/)
  expect(posts()[0].options.body).toBe(JSON.stringify({ body: `PERO_WAKE_V1 ${wake}` }))
  expect(JSON.stringify(calls)).not.toContain(privateText)
  expect(row('another')).toMatchObject({ state: 'accepted', wakeId: wake, commentId: 781, attemptCount: 1 })
  const accepted = new Date(now).toISOString()
  expect(signalInfo(db, privateText)).toEqual({ signalState: 'accepted', signalAcceptedAt: accepted, signalErrorCode: null })
  expect(signalHealth(db).lastAcceptedAt).toBe(accepted)
  expect(db.query(`SELECT 1 FROM assistant_requests WHERE status='queued'`).all()).toHaveLength(2)
})

test('startup probe is read-only and pins the numeric ID even if the entire repo is later replaced', async () => {
  await run(true)
  expect(calls).toHaveLength(2)
  restart()
  create()
  respond = () => Response.json({ ...repository, id: 123 })
  await run()
  expect(channel().degradedReason).toBe('unsafe_repo')
  expect(posts()).toHaveLength(0)
})

test('every batch revalidates privacy, repo identity, open PR, same-repo branches and marker', async () => {
  create('first')
  await run()
  const cases = [
    ['', { ...repository, private: false }], ['', { ...repository, private: undefined }],
    ['', { ...repository, visibility: 'public' }], ['', { ...repository, full_name: 'iamtoxa/my-blog-app' }],
    ['', { ...repository, id: null }], ['/pulls/37', { ...pr, number: 1 }], ['/pulls/37', { ...pr, state: 'closed' }],
    ['/pulls/37', { ...pr, merged: true }], ['/pulls/37', { ...pr, title: pr.title + ' ' }],
    ['/pulls/37', { ...pr, head: null }],
  ] as [string, unknown][]
  for (const branch of ['base', 'head'] as const) {
    for (const change of [{ ref: 'wrong' }, { repo: { ...repository, id: 777 } }, { repo: { ...repository, private: false } },
      { repo: { ...repository, full_name: 'fork/my-blog-app-signal' } }, { repo: null }]) {
      cases.push(['/pulls/37', { ...pr, [branch]: { ...pr[branch], ...change } }])
    }
  }
  for (const [i, [target, bad]] of cases.entries()) {
    create(String(i))
    respond = (path, method) => path === target ? Response.json(bad) : standard(path, method)
    await run()
    expect(row(String(i))).toMatchObject({ state: 'dead', safeErrorCode: target ? 'unsafe_pr' : 'unsafe_repo' })
  }
  expect(posts()).toHaveLength(1)
})

test('mixed private DNS results are blocked before any HTTP request', async () => {
  create()
  io.resolve = async () => ['8.8.8.8', '169.254.169.254']
  await run()
  expect(calls).toHaveLength(0)
  expect(channel().degradedReason).toBe('blocked_address')
})

for (const status of [301, 401, 403, 404, 422]) {
  test(`HTTP ${status} is terminal and does not leak provider text or follow redirects`, async () => {
    create()
    respond = (path, method) => method === 'POST'
      ? new Response(privateText, { status, headers: { location: 'https://not-github.invalid/' } }) : standard(path, method)
    await run()
    now += 3600_000
    expect(await run()).toBe(false)
    expect(calls).toHaveLength(3)
    expect(signalInfo(db, 'request')).toEqual({ signalState: 'dead', signalAcceptedAt: null, signalErrorCode: `http_${status}` })
    expect(channel().degradedReason).toBe(`http_${status}`)
    expect(db.query('SELECT status FROM assistant_requests').get()).toEqual({ status: 'queued' })
  })
}

test('uncertain POST: restart, bounded recent pages, exact UUID only, no second POST on confirmation', async () => {
  create()
  respond = (path, method) => {
    if (method === 'POST') throw new Error(privateText)
    return standard(path, method)
  }
  await run()
  const { nextAttemptAt, wakeId } = row()
  expect(row()).toMatchObject({ state: 'retry', safeErrorCode: 'network' })
  expect(nextAttemptAt - now).toBeGreaterThanOrEqual(5000)
  expect(nextAttemptAt - now).toBeLessThan(6000)
  expect(await run()).toBe(false)
  restart()
  now = nextAttemptAt
  const body = `PERO_WAKE_V1 ${wakeId}`
  respond = (path, method) => {
    if (path === '/pulls/37') return Response.json({ ...pr, comments: 401 })
    if (path === comments + '?per_page=100&page=5') return Response.json([{ id: 1, body: body + ' @mention' }])
    if (path === comments + '?per_page=100&page=4') return Response.json([{ id: 2, body }])
    return standard(path, method)
  }
  await run()
  expect(row()).toMatchObject({ state: 'accepted', commentId: 2, attemptCount: 2, safeErrorCode: null })
  expect(posts()).toHaveLength(1)
})

test('a malformed 201 is not acceptance; the last possible POST still gets read-only recovery', async () => {
  create()
  db.run(`UPDATE assistant_signals SET state='retry',attemptCount=6,wakeId=id`)
  respond = (path, method) => method === 'POST'
    ? Response.json({ id: privateText }, { status: 201 }) : standard(path, method)
  await run()
  expect(row()).toMatchObject({ state: 'retry', safeErrorCode: 'invalid_response', commentId: null })
  expect(channel().lastAcceptedAt).toBeNull()
  restart()
  now = row().nextAttemptAt
  const body = `PERO_WAKE_V1 ${row().wakeId}`
  respond = (path, method) => path.includes('?') ? Response.json([{ id: 33, body }]) : standard(path, method)
  await run()
  expect(row()).toMatchObject({ state: 'accepted', commentId: 33, safeErrorCode: null })
  expect(posts()).toHaveLength(1)
})

test('no match: revalidate after lookup, stop if public, do not trust a stale check', async () => {
  create()
  let visible = false
  respond = (path, method) => {
    if (method === 'POST') return new Response(null, { status: 503 })
    if (path.includes('?')) visible = true
    if (!path && visible) return Response.json({ ...repository, private: false })
    return standard(path, method)
  }
  await run()
  now = row().nextAttemptAt
  await run()
  expect(row()).toMatchObject({ state: 'dead', safeErrorCode: 'unsafe_repo' })
  expect(posts()).toHaveLength(1)
})

test('5xx retries use a single UUID and a finite backoff budget', async () => {
  create()
  respond = (path, method) => method === 'POST' ? new Response(null, { status: 502 }) : standard(path, method)
  for (const delay of [5, 15, 30, 60, 120, 300]) {
    await run()
    expect(row().nextAttemptAt - now).toBeGreaterThanOrEqual(delay * 1000)
    expect(row().nextAttemptAt - now).toBeLessThan((delay + 1) * 1000)
    now = row().nextAttemptAt
  }
  await run()
  expect(row()).toMatchObject({ state: 'retry', attemptCount: 7, safeErrorCode: 'http_502' })
  now = row().nextAttemptAt
  await run()
  expect(row()).toMatchObject({ state: 'dead', attemptCount: 8, safeErrorCode: 'attempt_limit' })
  expect(await run()).toBe(false)
  expect(posts()).toHaveLength(7)
  expect(new Set(posts().map(call => call.options.body)).size).toBe(1)
})

test('Retry-After and exhausted rate-limit reset block even fresh requests across restarts', async () => {
  create()
  const reset = Math.ceil(now / 1000) + 120
  respond = (path, method) => method === 'POST' ? new Response(null, { status: 429, headers: { 'Retry-After': '90',
    'X-RateLimit-Remaining': '0', 'X-RateLimit-Reset': String(reset) } }) : standard(path, method)
  await run()
  expect(row().nextAttemptAt).toBe(reset * 1000)
  create('fresh')
  restart()
  now = reset * 1000 - 1
  expect(await run()).toBe(false)
  now++
  respond = standard
  expect(await run()).toBe(true)
  expect(row('fresh').state).toBe('accepted')
})

test('Retry-After alone is honored even on preflight and cannot be bypassed by resignal', async () => {
  create()
  respond = () => new Response(null, { status: 429, headers: { 'Retry-After': '95' } })
  await run()
  expect(row().nextAttemptAt).toBe(now + 95_000)
  db.run('UPDATE assistant_signals SET createdAt=createdAt-61000')
  again()
  expect(await run()).toBe(false)
  expect(calls).toHaveLength(1)
})

test('disabling runtime signals during preflight prevents the POST', async () => {
  create()
  let enabled = true
  respond = (path, method) => {
    if (path === '/pulls/37') enabled = false
    return standard(path, method)
  }
  await runSignalOnce(db, () => enabled ? config : null, io, () => now)
  expect(posts()).toHaveLength(0)
  expect(row()).toMatchObject({ state: 'retry', safeErrorCode: 'config_changed' })
})

test('worker wake after commit is immediate, idempotent and stops cleanly', async () => {
  const probe = Promise.withResolvers<void>()
  const sent = Promise.withResolvers<void>()
  respond = (path, method) => {
    if (path === '/pulls/37') probe.resolve()
    if (method === 'POST') sent.resolve()
    return standard(path, method)
  }
  const stop = scheduleSignals(db, () => config, io)
  try {
    await probe.promise
    create()
    wakeSignals(db)
    wakeSignals(db)
    await sent.promise
    await Bun.sleep(5)
    expect(row().state).toBe('accepted')
  } finally { stop() }
  create('after')
  wakeSignals(db)
  await Bun.sleep(5)
  expect(posts()).toHaveLength(1)
  expect(row('after').state).toBe('pending')
}, 1500)

test('ten POST reservations per rolling minute, including across restart', async () => {
  for (let i = 0; i < 10; i++) {
    create(String(i))
    await run()
  }
  restart()
  create('extra')
  now += 59_999
  expect(await run()).toBe(false)
  expect(row('extra').attemptCount).toBe(0)
  expect(posts()).toHaveLength(10)
  now++
  await run()
  expect(posts()).toHaveLength(11)
})

test('cancel during preflight removes only its own batch member; no POST if the last request is claimed', async () => {
  create('a')
  create('b')
  respond = (path, method) => {
    if (path === '/pulls/37') cancel('a')
    return standard(path, method)
  }
  await run()
  expect(row('a').state).toBe('superseded')
  expect(row('b').state).toBe('accepted')
  create()
  respond = (path, method) => {
    if (path === '/pulls/37') db.run(`UPDATE assistant_requests SET status='in_progress' WHERE id='request'`)
    return standard(path, method)
  }
  await run()
  expect(row().state).toBe('superseded')
  expect(posts()).toHaveLength(1)
})

test('superseding the entire in-flight batch cannot release the channel or revive cancelled requests', async () => {
  create()
  const sent = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<Response>()
  respond = (path, method) => {
    if (method === 'POST') { sent.resolve(); return reply.promise }
    return standard(path, method)
  }
  const active = run()
  await sent.promise
  cancel('request')
  create('second')
  expect(await run()).toBe(false)
  reply.resolve(Response.json({ id: 800 }, { status: 201 }))
  await active
  expect(row()).toMatchObject({ state: 'superseded', commentId: null })
  respond = standard
  await run()
  expect(row('second').state).toBe('accepted')
  expect(posts()).toHaveLength(2)
})

test('single channel lease, expired send reconciled, stale response fenced', async () => {
  create()
  const sent = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<Response>()
  respond = (path, method) => {
    if (method === 'POST') { sent.resolve(); return reply.promise }
    return standard(path, method)
  }
  const first = run()
  await sent.promise
  expect(row().leaseExpiresAt).toBe(now + 60_000)
  now += 59_999
  expect(await run()).toBe(false)
  const body = `PERO_WAKE_V1 ${row().wakeId}`
  respond = (path, method) => path.includes('?') ? Response.json([{ id: 101, body }]) : standard(path, method)
  now++
  await run()
  reply.resolve(Response.json({ id: 102 }, { status: 201 }))
  await first
  expect(row()).toMatchObject({ state: 'accepted', commentId: 101, attemptCount: 2 })
  expect(posts()).toHaveLength(1)
})

test('a superseded repeat does not erase the previous GitHub acceptance time', async () => {
  create()
  await run()
  const accepted = new Date(now).toISOString()
  db.run('UPDATE assistant_signals SET createdAt=createdAt-61000')
  again()
  expect(signalInfo(db, 'request').signalAcceptedAt).toBe(accepted)
  cancel('request')
  expect(signalInfo(db, 'request')).toMatchObject({ signalState: 'superseded', signalAcceptedAt: accepted })
  expect(posts()).toHaveLength(1)
})

test('manual repeat is transactional, rate limited, and never resets an active lease or request', async () => {
  create()
  const initial = row().id
  expect(again).toThrow(expect.objectContaining({ code: 'RATE_LIMITED' }))
  db.run('UPDATE assistant_signals SET createdAt=createdAt-61000')
  const sent = Promise.withResolvers<void>()
  const reply = Promise.withResolvers<Response>()
  respond = () => { sent.resolve(); return reply.promise }
  const active = run()
  await sent.promise
  expect(again).toThrow(expect.objectContaining({ code: 'RATE_LIMITED' }))
  expect(row().state).toBe('sending')
  reply.resolve(new Response(null, { status: 401 }))
  await active
  again()
  expect(again).toThrow(expect.objectContaining({ code: 'RATE_LIMITED' }))
  expect(row().id).not.toBe(initial)
  expect(row().state).toBe('pending')
  expect(db.query('SELECT status FROM assistant_requests').all()).toEqual([{ status: 'queued' }])
})
