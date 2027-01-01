import { useMutation, useQuery } from '@tanstack/react-query'
import { routes, type Operation } from '@blog/shared'
import { client, request } from './api'

export function v2<T>(name: string, input: object = {}) {
  if (!Object.hasOwn(routes, name)) throw new Error('Неизвестная операция')
  const { method, path } = routes[name as Operation]
  const args: Record<string, unknown> = { ...input }
  const url = path.slice('/api/'.length).replace(/:(\w+)/g, (_, field: string) => {
    const id = args[field]
    delete args[field]
    return encodeURIComponent(String(id))
  })
  if (method !== 'GET') return request<T>(url, method, args)
  const query = new URLSearchParams()
  for (const [field, value] of Object.entries(args)) {
    if (value == null) continue
    if (Array.isArray(value)) value.forEach(v => query.append(field, v))
    else query.set(field, String(value))
  }
  return request<T>(query.size ? `${url}?${query}` : url)
}
export function useV2<T>(name: string, input: object = {}, enabled = true) {
  return useQuery({ queryKey: ['v2', name, input], queryFn: () => v2<T>(name, input), enabled, refetchInterval: 30000 })
}
export function useCommand<T = unknown>() {
  return useMutation({
    mutationFn: ({ name, input }: { name: string; input: object }) => v2<T>(name, input),
    // A lost response does not imply a failed commit. Re-read active data before retrying.
    onSettled: () => client.invalidateQueries({ queryKey: ['v2'] }),
  })
}
