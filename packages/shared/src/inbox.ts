import type { AssistantEvent, AssistantLink, ArtifactMeta } from './assistant'

export const requestStatuses = ['queued', 'in_progress', 'awaiting_input', 'completed', 'partial', 'failed', 'cancelled', 'needs_review'] as const
export type RequestStatus = typeof requestStatuses[number]
export type InboxRequest = {
  id: string; clientRequestId: string; body: string; actorKind: 'owner'; threadId: string
  replyToRequestId: string | null; retryOfRequestId: string | null; related: AssistantLink[]
  status: RequestStatus; createdAt: string; updatedAt: string; claimedAt: string | null; finishedAt: string | null
  sequence: number; revision: number; attempts: number; progressText: string | null; cancellationRequestedAt: string | null
  responseEventId: string | null; lastErrorCode: string | null; response: AssistantEvent | null; artifacts: ArtifactMeta[]
  signalState: 'disabled' | 'pending' | 'sending' | 'accepted' | 'retry' | 'dead' | 'superseded'
  signalAcceptedAt: string | null; signalErrorCode: string | null; pushQueuedAt: string | null
}
export type InboxPage = { requests: InboxRequest[]; nextCursor: string | null; activeCount: number }
export type InboxHealth = {
  queueEnabled: boolean; signalEnabled: boolean; lastAcceptedAt: string | null; lastClaimedAt: string | null
  queuedCount: number; oldestQueuedAt: string | null; lastResponseAt: string | null; needsReviewCount: number; degradedReason: string | null
}
export const inboxScopes = {
  list_assistant_requests: 'assistant:requests_read', get_assistant_request: 'assistant:requests_read',
  claim_assistant_request: 'assistant:requests_process', update_assistant_request_progress: 'assistant:requests_process',
  resolve_assistant_request: 'assistant:requests_process',
} as const
export type InboxOperation = keyof typeof inboxScopes
export function isInboxOperation(name: string): name is InboxOperation { return Object.hasOwn(inboxScopes, name) }

const base = '/api/v2/assistant/requests'
export const inboxRoutes = {
  send: { method: 'POST', path: base }, list: { method: 'GET', path: base },
  detail: { method: 'GET', path: `${base}/:id` }, cancel: { method: 'POST', path: `${base}/:id/cancel` },
  resignal: { method: 'POST', path: `${base}/:id/resignal` }, health: { method: 'GET', path: `${base}/integration/status` },
} as const
export type InboxRoute = keyof typeof inboxRoutes
const patterns = (Object.keys(inboxRoutes) as InboxRoute[]).map(name => ({ name,
  pattern: new RegExp('^' + inboxRoutes[name].path.replace(':id', '([a-f0-9-]{36})') + '$'),
}))
export function inboxRoute(method: string, path: string) {
  for (const { name, pattern } of patterns) {
    if (method !== inboxRoutes[name].method) continue
    const match = pattern.exec(path)
    if (match) return { kind: 'inbox' as const, name, id: match[1], query: name === 'list' ? ['threadId','status','cursor','limit'] : [] }
  }
}
