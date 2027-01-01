import type { Actor } from '@blog/shared'
import { z } from 'zod'
import type { Store } from './store'
export type { Actor }

const codes = { RATE_LIMITED: 429, INVALID_ARGUMENT: 400, NOT_FOUND: 404, CONFLICT: 409, FORBIDDEN: 403, UNAUTHENTICATED: 401, UNAVAILABLE: 503 }
export class DomainError extends Error {
  constructor(readonly code: keyof typeof codes, message: string, readonly currentRevision?: number) { super(message) }
  get status() { return codes[this.code] }
  body() { return { code: this.code, message: this.message, error: this.message, currentRevision: this.currentRevision } }
}
export function fail(...args: ConstructorParameters<typeof DomainError>): never { throw new DomainError(...args) }
export function safeError(error: unknown) {
  if (error instanceof DomainError) return error
  if (error instanceof z.ZodError || error instanceof SyntaxError) return new DomainError('INVALID_ARGUMENT', 'Некорректные данные запроса')
  return new DomainError('UNAVAILABLE', 'Операция временно недоступна')
}

export function operation<S extends z.ZodObject>(description: string, input: S,
  handler: (store: Store, data: z.output<S>, actor: Actor) => object) {
  return {
    description, input,
    run(store: Store, raw: unknown, actor: Actor) {
      const parsed = input.safeParse(raw)
      if (!parsed.success) {
        const path = parsed.error.issues[0]?.path.join('.')
        fail('INVALID_ARGUMENT', path ? `Проверьте поле ${path}` : 'Проверьте состав и значения полей')
      }
      return handler(store, parsed.data, actor)
    },
  }
}

// Called inside the same immediate transaction as the mutation. Store IDs, not stale card copies.
export function once(store: Store, namespace: string, key: string | undefined, input: unknown, fn: () => object) {
  if (!key) return { value: fn(), repeated: false }
  const fingerprint = Bun.CryptoHasher.hash('sha256', JSON.stringify(input), 'hex')
  const saved = store.db.query<{ fingerprint: string; result: string }, [string, string]>(
    'SELECT fingerprint, result FROM request_keys WHERE namespace=? AND key=?').get(namespace, key)
  if (saved) {
    if (fingerprint !== saved.fingerprint) fail('CONFLICT', 'Ключ повтора уже использован для других данных')
    return { value: JSON.parse(saved.result) as object, repeated: true }
  }
  const value = fn()
  store.db.query('INSERT INTO request_keys(namespace,key,fingerprint,result) VALUES (?,?,?,?)')
    .run(namespace, key, fingerprint, JSON.stringify(value))
  return { value, repeated: false }
}
