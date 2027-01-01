import type { Card, CardSummary } from './index'

export const reviewCommentLimit = 10000
export const reviewModes = ['new', 'deferred'] as const
export const reviewActions = ['reject', 'approve', 'defer', 'work'] as const
export type ReviewAction = typeof reviewActions[number]
export type ReviewMode = typeof reviewModes[number]
export type ReviewPage = { items: CardSummary[]; nextCursor: string | null; remainingCount: number; deferredCount: number }
export type ReviewUndo = { expectedRevision: number; idempotencyKey: string }
export type ReviewInput = ReviewUndo & { action: ReviewAction; rating?: number | null; comment?: string }
export type ReviewResult = { action: 'applied' | 'undone' | 'unchanged'; reviewId: string; item: Card; commentId: string | null }

const base = '/api/v2/items'
export const reviewRoutes = {
  queue: { method: 'GET', path: `${base}/review`, description: 'Очередь разбора идей' },
  apply: { method: 'POST', path: `${base}/:id/review`, description: 'Сохранить решение, оценку и отзыв автора' },
  undo: { method: 'POST', path: `${base}/:id/review/:reviewId/undo`, description: 'Отменить разбор без удаления истории' },
} as const
export type ReviewRoute = keyof typeof reviewRoutes
const patterns = (Object.keys(reviewRoutes) as ReviewRoute[]).map(name => ({ name,
  pattern: new RegExp('^' + reviewRoutes[name].path.replace(/:\w+/g, '([a-f0-9-]{36})') + '$'),
}))
export function reviewRoute(method: string, path: string) {
  for (const { name, pattern } of patterns) {
    if (method !== reviewRoutes[name].method) continue
    const match = pattern.exec(path)
    if (match) return { kind: 'review' as const, name, id: match[1], reviewId: match[2], query: name === 'queue' ? ['mode', 'limit', 'cursor'] : [] }
  }
}
