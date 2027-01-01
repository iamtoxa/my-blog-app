import { QueryClient, useMutation } from '@tanstack/react-query'
import type { ItemInput } from '@blog/shared'

export const client = new QueryClient({ defaultOptions: { queries: { retry: 1 } } })
export type Session = { authenticated: boolean; protected: boolean }
export async function request<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch('/api/' + path, {
    method, headers: { 'Content-Type': 'application/json', 'X-Pero': '1' }, body: JSON.stringify(body),
  })
  if (!res.ok) {
    if (res.status === 401 && path !== 'session') {
      client.setQueryData(['session'], { authenticated: false, protected: true })
      client.removeQueries({ queryKey: ['items'] })
    }
    const data = await res.json().catch(() => null)
    throw new Error(data?.error ?? 'Не удалось выполнить запрос')
  }
  return res.status === 204 ? undefined as T : res.json()
}

export function useSessionAction() {
  return useMutation({
    mutationFn: (password?: string) => password === undefined
      ? request<void>('session', 'DELETE').then(() => ({ authenticated: false, protected: true }))
      : request<Session>('session', 'POST', { password }),
    onSuccess: session => {
      client.setQueryData(['session'], session)
      if (!session.authenticated) client.removeQueries({ queryKey: ['items'] })
    },
  })
}

export function useSave() {
  return useMutation({
    mutationFn: ({ id, data }: { id?: string; data?: ItemInput }) =>
      request(id ? `items/${id}` : 'items', !data ? 'DELETE' : id ? 'PUT' : 'POST', data),
    onSuccess: () => client.invalidateQueries({ queryKey: ['items'] }),
  })
}
