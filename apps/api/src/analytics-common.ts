import { z } from 'zod'
import { fail } from './domain'

export const opaqueId = z.string().trim().min(1).max(255).regex(/^[^\x00-\x1f]+$/)
export const handle = z.string().trim().max(255).nullish()
export const idempotencyKey = opaqueId.optional()
// Millisecond precision is the storage boundary. Never round two distinct measurements together.
export const utc = z.iso.datetime().max(24)
export const page = { limit: z.int().min(1).max(100).optional(), cursor: z.base64url().max(2048).optional() }
export const minute = 60_000
export const windows = {
  h24: { hours: 24, tolerance: 6 },
  h72: { hours: 72, tolerance: 12 },
  d7: { hours: 168, tolerance: 24 },
} as const
export type Standard = keyof typeof windows
export const standard = Object.keys(windows) as Standard[]

export function iso(time: number | string) {
  return new Date(time).toISOString()
}

export function localClock(timezone: string) {
  const formatter = new Intl.DateTimeFormat('sv-SE', {
    timeZone: timezone, dateStyle: 'short', timeStyle: 'short', hourCycle: 'h23',
  })
  return (time: number | string) => {
    const [date, clock] = formatter.format(new Date(time)).split(' ')
    return { date, time: clock }
  }
}

// A continuation belongs to a particular query, not merely to a timestamp.
const cursorSchema = z.strictObject({ scope: z.string(), time: utc, id: z.uuid(), asOf: utc.optional() })
export function pagination(scope: unknown[], cursor?: string) {
  const key = Bun.hash(JSON.stringify(scope)).toString(16)
  const encode = (time: string, id: string, asOf?: string) =>
    Buffer.from(JSON.stringify({ scope: key, time, id, asOf })).toString('base64url')
  if (cursor === undefined) return { encode }
  let value: unknown
  try {
    value = JSON.parse(Buffer.from(cursor, 'base64url').toString())
  } catch {
    fail('INVALID_ARGUMENT', 'Некорректный курсор')
  }
  const decoded = cursorSchema.safeParse(value)
  if (!decoded.success || decoded.data.scope !== key) fail('INVALID_ARGUMENT', 'Курсор не соответствует фильтрам')
  return { encode, after: decoded.data }
}
