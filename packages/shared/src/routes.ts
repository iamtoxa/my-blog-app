import { isInboxOperation } from './inbox'

// Public paths, allowed filters and permissions are shared by the client, BFF and API.
const page = 'limit cursor'
const range = `source capturedFrom capturedTo ${page}`
const route = (method: 'GET' | 'POST' | 'PATCH', path: string, scope: string, query = '') =>
  ({ method, path: `/api/v2/${path}`, scope, query: query ? query.split(' ') : [] })
export const routes = {
  list_items_v2: route('GET', 'items', 'items:read', `kind channel topicId format decision productionStage status date dateFrom dateTo search priority archived ids excludeDecisions sort ${page}`),
  get_item_v2: route('GET', 'items/:id', 'items:read'),
  create_item_v2: route('POST', 'items', 'items:create'),
  update_item_v2: route('PATCH', 'items/:id', 'items:update'),
  append_item_comment: route('POST', 'items/:itemId/comments', 'items:update'),
  list_item_comments: route('GET', 'items/:itemId/comments', 'items:read', page),
  set_item_decision: route('POST', 'items/:id/decision', 'items:update'),
  set_production_stage: route('POST', 'items/:id/stage', 'items:update'),
  archive_item: route('POST', 'items/:id/archive', 'items:archive'),
  restore_item: route('POST', 'items/:id/restore', 'items:archive'),
  correct_publication: route('POST', 'items/:id/correction', 'items:correct'),
  list_topics: route('GET', 'topics', 'settings:read', 'includeArchived'),
  upsert_topic: route('POST', 'topics', 'settings:write'),
  get_blog_settings: route('GET', 'settings', 'settings:read'),
  update_blog_settings: route('PATCH', 'settings', 'settings:write'),
  upsert_published_media: route('POST', 'publications/import', 'analytics:write'),
  upsert_publication_snapshot: route('POST', 'publications/:itemId/snapshots', 'analytics:write'),
  list_publication_snapshots: route('GET', 'publications/:itemId/snapshots', 'analytics:read', `checkpoint ${range}`),
  upsert_account_snapshot: route('POST', 'account-snapshots', 'analytics:write'),
  list_account_snapshots: route('GET', 'account-snapshots', 'analytics:read', `platform accountId ${range}`),
  list_due_checkpoints: route('GET', 'analytics/due', 'analytics:read', `platform accountId asOf horizonHours includeOverdue ${page}`),
  get_analytics_summary: route('GET', 'analytics/summary', 'analytics:read', 'platform accountId dateFrom dateTo groupBy checkpoint source'),
  list_experiments: route('GET', 'experiments', 'experiments:read', `status topicId ${page}`),
  get_experiment: route('GET', 'experiments/:id', 'experiments:read'),
  create_experiment: route('POST', 'experiments', 'experiments:write'),
  update_experiment: route('PATCH', 'experiments/:id', 'experiments:write'),
  link_experiment_item: route('POST', 'experiments/:experimentId/link', 'experiments:write'),
  unlink_experiment_item: route('POST', 'experiments/:experimentId/unlink', 'experiments:write'),
  conclude_experiment: route('POST', 'experiments/:id/conclude', 'experiments:write'),
  create_assistant_event: route('POST', 'assistant/events', 'assistant:write'),
  list_assistant_events: route('GET', 'assistant/events', 'assistant:read', `category status operationId unread dateFrom dateTo search ${page}`),
  get_assistant_event: route('GET', 'assistant/events/:id', 'assistant:read'),
  begin_assistant_artifact: route('POST', 'assistant/artifacts/begin', 'assistant:artifact_write'),
  upload_assistant_artifact_chunk: route('POST', 'assistant/artifacts/:uploadId/chunks', 'assistant:artifact_write'),
  get_assistant_artifact_upload: route('GET', 'assistant/artifacts/:uploadId/upload', 'assistant:artifact_write'),
  complete_assistant_artifact: route('POST', 'assistant/artifacts/:uploadId/complete', 'assistant:artifact_write'),
}
export type Operation = keyof typeof routes
export const legacyScopes = {
  list_ideas: 'items:read', get_idea: 'items:read', list_publications: 'items:read', get_publication: 'items:read',
  create_idea: 'items:create', create_publication: 'items:create', update_idea: 'items:update', update_publication: 'items:update',
  schedule_idea: 'items:update', unschedule_publication: 'items:update', delete_idea: 'items:delete', delete_publication: 'items:delete',
}
export const producerScopes = ['items:read', 'items:create', 'items:update', 'settings:read', 'analytics:read', 'analytics:write', 'experiments:read', 'experiments:write',
  'assistant:read', 'assistant:write', 'assistant:artifact_write']
export function canProduce(name: string) {
  if (isInboxOperation(name)) return true
  const scope = Object.hasOwn(routes, name) ? routes[name as Operation].scope :
    Object.hasOwn(legacyScopes, name) ? legacyScopes[name as keyof typeof legacyScopes] : ''
  return producerScopes.includes(scope)
}
const patterns = (Object.keys(routes) as Operation[]).map(name => ({ name,
  pattern: new RegExp('^' + routes[name].path.replace(/:(\w+)/g, '(?<$1>[0-9a-fA-F-]{36})') + '$'),
}))
export function matchRoute(method: string, path: string) {
  for (const { name, pattern } of patterns) {
    if (method !== routes[name].method) continue
    const match = pattern.exec(path)
    if (match) return { name, params: match.groups ?? {}, query: routes[name].query }
  }
}
