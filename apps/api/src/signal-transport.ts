import { resolve4 } from 'node:dns/promises'
import { isIPv4 } from 'node:net'
import { z } from 'zod'

const repo = 'iamtoxa/my-blog-app-signal'
const host = 'api.github.com'
const base = `https://${host}/repos/${repo}`

export type SignalConfig = { pr: number; token: string; version: string; timeout: number }
export function signalConfig(env: Record<string, string | undefined> = process.env): SignalConfig | null {
  const { ASSISTANT_SIGNAL_REPO: name, ASSISTANT_SIGNAL_PR_NUMBER: number, ASSISTANT_SIGNAL_GITHUB_TOKEN: token,
    ASSISTANT_SIGNAL_API_VERSION: version, ASSISTANT_SIGNAL_TIMEOUT_MS: timeout = '8000' } = env
  if (env.NODE_ENV !== 'production' || env.LOCAL_DEV === 'true' || env.ASSISTANT_SIGNAL_ENABLED !== 'true' ||
    name !== repo || !number || !/^[1-9]\d*$/.test(number) || !Number.isSafeInteger(Number(number)) ||
    !token || !/^(?:github_pat_|ghs_)[a-zA-Z0-9_]+$/.test(token) ||
    !version || !/^\d{4}-\d{2}-\d{2}$/.test(version) ||
    !/^\d+$/.test(timeout) || Number(timeout) < 1000 || Number(timeout) > 10_000) return null
  return { pr: Number(number), token, version, timeout: Number(timeout) }
}

// Same IPv4-only egress policy as push. Resolve once per attempt and pin the TLS connection.
function publicIPv4(address: string) {
  if (!isIPv4(address)) return false
  const [a, b, c] = address.split('.').map(Number)
  return a !== 0 && a !== 10 && a !== 127 && a < 224 &&
    !(a === 100 && b >= 64 && b < 128) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b < 32) && !(a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) && !(a === 203 && b === 0 && c === 113)
}

export type SignalIO = {
  resolve: (host: string) => Promise<string[]>
  fetch: (url: string, options: BunFetchRequestInit) => Promise<Response>
}
export const transport: SignalIO = { resolve: host => resolve4(host), fetch: (url, options) => fetch(url, options) }

export class SignalFailure {
  constructor(readonly code: string, readonly retry = false, readonly blockedUntil = 0) {}
}

function rateDeadline(headers: Headers, now: number) {
  const retry = headers.get('retry-after')
  const reset = Number(headers.get('x-ratelimit-reset')) * 1000
  const after = retry && /^\d+$/.test(retry) ? now + Number(retry) * 1000 : Date.parse(retry ?? '')
  const valid = (time: number) => Number.isSafeInteger(time) && time > now ? time : 0
  return Math.max(valid(after), headers.get('x-ratelimit-remaining') === '0' ? valid(reset) || now + 60_000 : 0)
}

const id = z.int().positive()
const repository = z.object({ id, full_name: z.literal(repo), private: z.literal(true), visibility: z.literal('private').optional() })
const pull = z.object({
  number: id, state: z.literal('open'), merged: z.literal(false), title: z.literal('PERO_SIGNAL_CHANNEL_V1'),
  base: z.object({ ref: z.literal('main'), repo: repository }),
  head: z.object({ ref: z.literal('wake'), repo: repository }),
  comments: z.int().nonnegative().optional(),
})
const comment = z.object({ id })

export async function connect(config: SignalConfig, io: SignalIO, clock: () => number, stop: AbortSignal) {
  const deadline = AbortSignal.any([stop, AbortSignal.timeout(50_000)])
  const timeout = () => AbortSignal.any([deadline, AbortSignal.timeout(config.timeout)])
  const dns = timeout()
  const addresses = await Promise.race([
    io.resolve(host),
    new Promise<never>((_, reject) => dns.addEventListener('abort', () => reject(dns.reason), { once: true })),
  ])
  if (!addresses.length) throw new SignalFailure('dns', true)
  if (!addresses.every(publicIPv4)) throw new SignalFailure('blocked_address')
  const comments = `/issues/${config.pr}/comments`
  let blockedUntil = 0

  async function request(path: string, body?: string) {
    deadline.throwIfAborted()
    if (blockedUntil > clock()) throw new SignalFailure('rate_limited', true, blockedUntil)
    const url = new URL(base + path)
    url.hostname = addresses[0]
    const response = await io.fetch(url.href, {
      method: body ? 'POST' : 'GET', redirect: 'error', proxy: false, signal: timeout(),
      tls: { serverName: host, rejectUnauthorized: true },
      headers: { Host: host, Authorization: `Bearer ${config.token}`, Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': config.version, 'User-Agent': 'pero-signal', ...(body && { 'Content-Type': 'application/json' }) },
      body: body && JSON.stringify({ body }),
    })
    const status = response.status
    blockedUntil = rateDeadline(response.headers, clock())
    if (status !== (body ? 201 : 200)) {
      void response.body?.cancel().catch(() => {})
      const retry = status === 408 || status === 429 || status >= 500 || (status === 403 && blockedUntil > 0)
      throw new SignalFailure(`http_${status}`, retry, blockedUntil || (status === 429 ? clock() + 60_000 : 0))
    }
    return response.json() as Promise<unknown>
  }

  return {
    get blockedUntil() { return blockedUntil },
    async verify(pinnedId: number | null) {
      const target = repository.safeParse(await request('')).data
      if (!target || (pinnedId !== null && target.id !== pinnedId)) throw new SignalFailure('unsafe_repo')
      const pr = pull.safeParse(await request(`/pulls/${config.pr}`)).data
      if (!pr || pr.number !== config.pr || pr.base.repo.id !== target.id || pr.head.repo.id !== target.id) {
        throw new SignalFailure('unsafe_pr')
      }
      return { repoId: target.id, count: pr.comments ?? 0 }
    },
    async find(wake: string, count: number): Promise<number | null> {
      // Issue comments are oldest-first. Never follow URLs supplied by GitHub or comment authors.
      const last = Math.max(1, Math.ceil(count / 100))
      for (let page = last; page >= Math.max(1, last - 1); page--) {
        const rows = await request(`${comments}?per_page=100&page=${page}`)
        if (!Array.isArray(rows)) throw new SignalFailure('invalid_response', true)
        for (const row of rows) {
          if (row?.body === `PERO_WAKE_V1 ${wake}` && id.safeParse(row.id).success) return row.id
        }
      }
      return null
    },
    async post(wake: string): Promise<number> {
      if (!/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(wake)) {
        throw new SignalFailure('invalid_uuid')
      }
      const row = comment.safeParse(await request(comments, `PERO_WAKE_V1 ${wake}`)).data
      if (!row) throw new SignalFailure('invalid_response', true)
      return row.id
    },
  }
}
