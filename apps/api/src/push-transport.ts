import { createECDH, ECDH } from 'node:crypto'
import { resolve4 } from 'node:dns/promises'
import { isIPv4 } from 'node:net'
import { generateRequestDetails, type PushSubscription, type VapidKeys } from 'web-push'

export type Vapid = VapidKeys & { subject: string }

function decode(value: string, size: number) {
  const bytes = Buffer.from(value, 'base64url')
  if (bytes.length !== size || bytes.toString('base64url') !== value) throw new Error('Invalid key')
  return bytes
}

export function vapid(): Vapid | null {
  const { VAPID_SUBJECT: subject, VAPID_PUBLIC_KEY: publicKey, VAPID_PRIVATE_KEY: privateKey } = process.env
  if (!subject || !publicKey || !privateKey) return null
  try {
    const url = new URL(subject)
    if (!['https:', 'mailto:'].includes(url.protocol) || url.username || url.password ||
      (url.protocol === 'mailto:' && !/^[^\s@]+@[^\s@]+$/.test(url.pathname))) return null
    const key = createECDH('prime256v1')
    key.setPrivateKey(decode(privateKey, 32))
    if (key.getPublicKey().toString('base64url') !== publicKey) return null
    return { subject, publicKey, privateKey }
  } catch { return null }
}

export function validKeys({ auth, p256dh }: PushSubscription['keys']) {
  try {
    decode(auth, 16)
    const key = decode(p256dh, 65)
    return key[0] === 4 && ECDH.convertKey(key, 'prime256v1').equals(key)
  } catch { return false }
}

// Match canonical subscription routes only, not arbitrary resources on those origins.
const services = [
  /^https:\/\/fcm\.googleapis\.com\/(?:fcm\/send|wp)\/[\w:=-]+$/,
  /^https:\/\/updates\.push\.services\.mozilla\.com\/wpush\/v[12]\/[\w=-]+$/,
  /^https:\/\/web\.push\.apple\.com\/[\w=-]+$/,
  /^https:\/\/[a-z0-9-]+\.notify\.windows\.com\/w\/\?token=[\w%+=/-]+$/,
]
export function trustedEndpoint(endpoint: string) {
  return endpoint.length <= 4096 && services.some(pattern => pattern.test(endpoint)) && new URL(endpoint).href === endpoint
}

// Dial only A records. Never fall back to another lookup, IPv6 translation or an environment proxy.
function publicIPv4(address: string) {
  if (!isIPv4(address)) return false
  const [a, b, c] = address.split('.').map(Number)
  return a !== 0 && a !== 10 && a !== 127 && a < 224 &&
    !(a === 100 && b >= 64 && b < 128) && !(a === 169 && b === 254) &&
    !(a === 172 && b >= 16 && b < 32) && !(a === 192 && (b === 0 || b === 168 || (b === 88 && c === 99))) &&
    !(a === 198 && (b === 18 || b === 19 || (b === 51 && c === 100))) && !(a === 203 && b === 0 && c === 113)
}

export type Transport = {
  resolve: (host: string) => Promise<string[]>
  post: (url: string, options: BunFetchRequestInit) => Promise<Response>
}
export const transport: Transport = { resolve: host => resolve4(host), post: (url, options) => fetch(url, options) }

export async function sendPush(io: Transport, subscription: PushSubscription, credentials: Vapid,
  prepare: () => { payload: object; ttl: number; topic?: string } | null) {
  if (!trustedEndpoint(subscription.endpoint)) return 'blocked'
  const target = new URL(subscription.endpoint)
  const signal = AbortSignal.timeout(10_000)
  const addresses = await Promise.race([
    io.resolve(target.hostname),
    new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(signal.reason), { once: true })),
  ])
  if (!addresses.length) return 'network'
  if (!addresses.every(publicIPv4)) return 'blocked'
  const message = prepare()
  if (!message) return 'skipped'
  let request
  try {
    request = generateRequestDetails(subscription, JSON.stringify(message.payload), {
      vapidDetails: credentials, TTL: message.ttl, contentEncoding: 'aes128gcm',
      ...(message.topic ? { topic: message.topic } : {}),
    })
  } catch { return 'encryption' }
  const host = target.hostname
  target.hostname = addresses[0]
  const response = await io.post(target.href, {
    method: 'POST', headers: { ...request.headers, Host: host }, body: new Uint8Array(request.body),
    tls: { serverName: host, rejectUnauthorized: true }, proxy: false, redirect: 'manual', signal,
  })
  void response.body?.cancel().catch(() => {})
  return response.status
}
