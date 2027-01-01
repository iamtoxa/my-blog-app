import type { Actor } from './index'
import { inboxRoute } from './inbox'
import { reviewRoute } from './review'

export const assistantCategories = ['sync', 'idea', 'analysis', 'experiment', 'milestone', 'question', 'task', 'warning'] as const
export const assistantStatuses = ['started', 'progress', 'completed', 'partial', 'failed', 'needs_action', 'info', 'cancelled'] as const
export const assistantSections = ['calendar', 'ideas', 'production', 'analytics', 'experiments', 'settings', 'assistant'] as const
export const summaryKeys = ['publishedFound', 'publishedCreated', 'publishedUpdated', 'snapshotsCreated', 'checkpointsMeasured',
  'creditsUsed', 'creditsUsedToday', 'dailyCreditLimit', 'warningsCount'] as const
export type AssistantCategory = typeof assistantCategories[number]
export type AssistantStatus = typeof assistantStatuses[number]
export type AssistantLink = {
  kind: 'item' | 'experiment' | 'analytics' | 'artifact' | 'assistant_event' | 'section' | 'assistant_request'
  id?: string; section?: typeof assistantSections[number]; label?: string
}
export type AssistantEvent = {
  id: string; category: AssistantCategory; status: AssistantStatus; severity: 'info' | 'success' | 'attention' | 'urgent'
  title: string; body: string; createdAt: string; occurredAt: string; readAt: string | null; actorKind: Actor
  operationId: string | null; pushPolicy: 'default' | 'silent'; related: AssistantLink[]
  summary: Partial<Record<typeof summaryKeys[number], number>>
}
export type ArtifactMeta = {
  artifactId: string; fileName: string; mimeType: 'application/pdf'; sizeBytes: number; sha256: string; status: 'ready'
}
export type AssistantPage = { events: AssistantEvent[]; nextCursor: string | null; unreadCount: number; cutoff: number }
export type AssistantDetail = { event: AssistantEvent; related: AssistantLink[]; artifacts: ArtifactMeta[] }

// Session routes are deliberately absent from the MCP registry, even for the full MCP token.
export function ownerRoute(method: string, path: string) {
  const base = '/api/v2/assistant/'
  if (!path.startsWith(base)) return reviewRoute(method, path)
  const target = path.slice(base.length)
  if (target.startsWith('requests')) return inboxRoute(method, path)
  if (method === 'POST') {
    if (target === 'events/read-all') return { kind: 'read-all' } as const
    const event = /^events\/([a-f0-9-]{36})\/(read|unread)$/.exec(target)
    if (event) return { kind: 'event', id: event[1], read: event[2] === 'read' } as const
  }
  if (method === 'GET') {
    const file = /^artifacts\/([a-f0-9-]{36})\/file$/.exec(target)
    if (file) return { kind: 'file', id: file[1] } as const
  }
  if ((target === 'notification-settings' && ['GET', 'PATCH'].includes(method)) ||
    (target === 'push/config' && method === 'GET') || (target === 'push/test' && method === 'POST') ||
    (target === 'push/subscriptions' && ['GET', 'POST'].includes(method)) ||
    (/^push\/subscriptions\/[a-f0-9-]{36}$/.test(target) && ['PATCH', 'DELETE'].includes(method))) return { kind: 'push' } as const
}
