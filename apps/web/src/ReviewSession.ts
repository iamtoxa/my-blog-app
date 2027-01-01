import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import type { CardSummary, ReviewAction, ReviewInput, ReviewMode, ReviewPage, ReviewResult, ReviewUndo } from '@blog/shared'
import { client, request } from './api'

const base = 'v2/items'
const queueKey = (mode: ReviewMode) => ['v2', 'review', mode]
const messages = { approve: 'Идея одобрена', work: 'Идея в работе', reject: 'Идея отклонена', defer: 'Идея отложена' }
type Draft = { comment: string; rating?: number | null }
type Decision = { item: CardSummary; mode: ReviewMode; draft: Draft; action: ReviewAction }
type Last = Decision & { reviewId: string; revision: number }
type Attempt = { kind: 'apply'; decision: Decision; payload: ReviewInput } | { kind: 'undo'; decision: Last; payload: ReviewUndo }
type Problem = { attempt: Attempt; uncertain: boolean; message: string }

// Re-deferred and skipped ideas stay eligible on the server. Keep only a cursor
// for fully skipped pages, not an ever-growing copy of the bank.
function newPass() {
  return { skipped: new Set<string>(), cursor: null as string | null, excluded: 0 }
}
async function load(mode: ReviewMode, pass: ReturnType<typeof newPass>, signal: AbortSignal) {
  let { cursor, excluded } = pass
  for (;;) {
    const params = new URLSearchParams({ mode, limit: '10' })
    if (cursor) params.set('cursor', cursor)
    const page: ReviewPage = await request(`${base}/review?${params}`)
    signal.throwIfAborted()
    const items = page.items.filter(item => !pass.skipped.has(item.id))
    excluded += page.items.length - items.length
    cursor = page.nextCursor
    if (items.length || !cursor) return { ...page, items, remainingCount: Math.max(items.length, page.remainingCount - excluded) }
    pass.cursor = cursor
    pass.excluded = excluded
  }
}

async function send(attempt: Attempt) {
  const path = `${base}/${attempt.decision.item.id}/review` + (attempt.kind === 'undo' ? `/${attempt.decision.reviewId}/undo` : '')
  const animation = attempt.kind === 'apply' && !matchMedia('(prefers-reduced-motion: reduce)').matches
  const [result] = await Promise.all([request<ReviewResult>(path, 'POST', attempt.payload),
    animation && new Promise(resolve => setTimeout(resolve, 210))])
  return result
}

export function useReviewSession(active: boolean) {
  const [mode, setMode] = useState<ReviewMode>('new')
  const [held, hold] = useState<CardSummary>()
  const [last, remember] = useState<Last>()
  const [problem, warn] = useState<Problem>()
  const [notice, announce] = useState('')
  const [counts, count] = useState({ approve: 0, reject: 0, work: 0, defer: 0 })
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const pass = useRef(newPass())
  const busy = useRef(false)
  const key = queueKey(mode)
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => load(mode, pass.current, signal), enabled: active,
    refetchOnWindowFocus: false, retry: 1 })
  const items = query.data?.items ?? []
  const item = held ?? items[0]
  const next = items.find(row => row.id !== item?.id)
  const draft = drafts[item?.id] ?? { comment: '' }
  const [offline, disconnected] = useState(!navigator.onLine)
  useEffect(() => {
    function update() { disconnected(!navigator.onLine) }
    function sync() {
      if (!active || document.hidden) return
      pass.current.cursor = null
      pass.current.excluded = 0
      void client.invalidateQueries({ queryKey: ['v2', 'review'] })
    }
    window.addEventListener('online', update)
    window.addEventListener('offline', update)
    window.addEventListener('focus', sync)
    document.addEventListener('visibilitychange', sync)
    return () => {
      window.removeEventListener('online', update)
      window.removeEventListener('offline', update)
      window.removeEventListener('focus', sync)
      document.removeEventListener('visibilitychange', sync)
    }
  }, [active])
  useEffect(() => {
    if (!notice) return
    const timer = window.setTimeout(() => announce(''), 3500)
    return () => window.clearTimeout(timer)
  }, [notice])
  useEffect(() => {
    if (active && item && !held && !query.isFetching) hold(item)
    if (!active && !busy.current && !problem) {
      hold(undefined)
      pass.current = newPass()
      setMode('new')
    }
  }, [active, item, held, query.isFetching, problem])

  function changeMode(value: ReviewMode) {
    if (busy.current || problem?.uncertain || mode === value) return
    warn(undefined)
    pass.current = newPass()
    hold(undefined)
    setMode(value)
  }
  const mutation = useMutation({ mutationFn: send, retry: false, networkMode: 'always',
    onSuccess: async (result, attempt) => {
      const { decision } = attempt
      const { item: before, action } = decision
      const undo = attempt.kind === 'undo'
      const current = result.item
      const fresh = current.revision === attempt.payload.expectedRevision + 1
      await client.cancelQueries({ queryKey: ['v2', 'review'] })
      const target = undo ? decision.mode : mode
      if (target !== mode) pass.current = newPass()
      setMode(target)
      if (undo) {
        pass.current.skipped.delete(before.id)
        pass.current.cursor = null
        pass.current.excluded = 0
      } else if (target === 'deferred' && action === 'defer') pass.current.skipped.add(before.id)
      const updated = client.setQueryData<ReviewPage>(queueKey(target), old => {
        if (!old) return old
        const rest = old.items.filter(row => row.id !== before.id)
        const items = undo && fresh ? [current, ...rest] : rest
        const deferredDelta = (target === 'deferred' ? -1 : 0) + Number(action === 'defer')
        return { ...old, items, remainingCount: Math.max(0, old.remainingCount + (undo ? 1 : -1)),
          deferredCount: Math.max(0, old.deferredCount + (undo ? -1 : 1) * deferredDelta) }
      })
      hold(undo && fresh ? current : updated?.items[0])
      setDrafts(previous => {
        const copy = { ...previous }
        if (undo) copy[before.id] = decision.draft
        else delete copy[before.id]
        return copy
      })
      remember(undo || !fresh ? undefined : { ...decision, reviewId: result.reviewId, revision: current.revision })
      count(prev => ({ ...prev, [action]: prev[action] + (undo ? -1 : 1) }))
      announce(!fresh ? 'Запись подтверждена. Карточка уже изменилась.' : undo ? 'Решение отменено' : messages[action])
      warn(undefined)
      client.setQueriesData<{ item: CardSummary }>({ queryKey: ['v2', 'get_item_v2', { id: current.id }] }, old =>
        old && old.item.revision <= current.revision ? { ...old, item: current } : old)
      void client.invalidateQueries({ queryKey: ['v2'] })
    },
    onError: (error, attempt) => {
      const code = 'code' in error ? error.code : undefined
      const conflict = code === 'CONFLICT' || code === 'NOT_FOUND'
      const uncertain = !conflict && code !== 'INVALID_ARGUMENT' && code !== 'FORBIDDEN'
      warn({ attempt, uncertain, message: conflict ? 'Карточка уже изменилась. Сверьте данные перед следующим решением.'
        : uncertain ? 'Нет подтверждения от сервера. Повторите тот же запрос — отзыв не продублируется.' : error.message })
      if (conflict) void client.invalidateQueries({ queryKey: ['v2'] })
    },
    onSettled: () => { busy.current = false },
  })
  function run(attempt: Attempt) {
    if (busy.current || offline) return
    busy.current = true
    announce('')
    mutation.mutate(attempt)
  }
  // Never replace a visible revision under the user's finger on focus or reconnect.
  const changed = !!held && !!query.data && !items.some(row => row.id === held.id && row.revision === held.revision)
  const blocked = !!problem || !!changed || mutation.isPending || (!held && query.isFetching)
  function apply(action: ReviewAction) {
    if (!item || blocked || offline) return
    run({ kind: 'apply', decision: { item, mode, action, draft }, payload: {
      action, expectedRevision: item.revision, idempotencyKey: `review:${crypto.randomUUID()}`,
      rating: draft.rating, comment: draft.comment.trim() ? draft.comment : undefined,
    } })
  }
  function undo() {
    if (!last || blocked) return
    run({ kind: 'undo', decision: last, payload: { expectedRevision: last.revision, idempotencyKey: `undo:${crypto.randomUUID()}` } })
  }
  async function refresh(skip = false) {
    if (busy.current || problem?.uncertain) return
    pass.current.cursor = null
    pass.current.excluded = 0
    if (skip && item) pass.current.skipped.add(item.id)
    const result = await query.refetch()
    if (!result.isSuccess) return
    if (problem?.attempt.kind === 'undo') remember(undefined)
    hold(result.data.items.find(row => row.id === item?.id) ?? result.data.items[0])
    warn(undefined)
  }
  return { mode, changeMode, query, item, next, draft, apply, undo, refresh, last, problem, notice, counts, offline,
    onDraft: (value: Draft) => setDrafts(prev => ({ ...prev, [item.id]: value })), blocked, changed,
    retry: () => { if (problem?.uncertain) run(problem.attempt) }, pending: mutation.isPending,
    leaving: mutation.isPending && mutation.variables.kind === 'apply' ? mutation.variables.decision.action : undefined }
}
