import { QueryClient, useMutation } from '@tanstack/react-query'
import { useUI } from './model'
import { setBadge } from './pwa'

export function clearPrivateData() {
  client.removeQueries({ predicate: query => query.queryKey[0] !== 'session' })
  client.getMutationCache().clear()
  useUI.setState(useUI.getInitialState(), true)
  void setBadge(0)
}

export const client = new QueryClient({ defaultOptions: { queries: { retry: 1 } } })
export type Session = { authenticated: boolean; protected: boolean; access?: { producer: boolean; rest: boolean; scopes: string[] } }
export async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch('/api/' + path, {
    method, headers: { 'Content-Type': 'application/json', 'X-Pero': '1' }, body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000), redirect: 'error', cache: 'no-store',
  }).catch(() => {
    throw new Error(method === 'GET' ? 'Нет связи с сервером' : 'Ответ не получен. Проверьте результат перед повтором.')
  })
  if (!res.ok) {
    if (res.status === 401 && path !== 'session') {
      client.setQueryData(['session'], { authenticated: false, protected: true })
    }
    const data = await res.json().catch(() => null)
    throw Object.assign(new Error(data?.error ?? 'Не удалось выполнить запрос'), { code: data?.code, currentRevision: data?.currentRevision })
  }
  return res.status === 204 ? undefined as T : res.json()
}

export function useSessionAction() {
  return useMutation({
    mutationFn: (password?: string) => password === undefined
      ? request<void>('session', 'DELETE').then(() => ({ authenticated: false, protected: true }))
      : request<Session>('session', 'POST', { password }),
    onSuccess: async session => {
      await client.cancelQueries({ queryKey: ['session'] })
      if (!session.authenticated) history.replaceState(null, '', '/')
      client.setQueryData(['session'], session)
    },
  })
}
