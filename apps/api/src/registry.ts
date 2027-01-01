import { canProduce, routes, type Operation, type Actor, type InboxOperation } from '@blog/shared'
import { core } from './core'
import { assistant, directEvents } from './assistant'
import { artifacts } from './artifacts'
import { analytics, initAnalytics } from './analytics'
import { experiments, experimentLinksForItem, initExperiments } from './experiments'
import type { Store } from './store'
import { fail } from './domain'
import { inboxProducer } from './inbox-producer'
import { expireRequests } from './inbox-common'

export const producerOperations = inboxProducer satisfies Record<InboxOperation, unknown>
export function executeProducer(store: Store, name: InboxOperation, input: unknown, actor: Actor) {
  if (actor !== 'producer') fail('FORBIDDEN', 'Только для MCP продюсера')
  expireRequests(store.db)
  const run = store.db.transaction(() => producerOperations[name].run(store, input, actor))
  return name.startsWith('list_') || name.startsWith('get_') ? run.deferred() : run.immediate()
}

export const operations = { ...core, ...analytics, ...experiments, ...assistant, ...artifacts } satisfies Record<Operation, unknown>
export function initialize(store: Store) {
  store.db.transaction(() => {
    initAnalytics(store.db)
    initExperiments(store.db)
  }).immediate()
}
export function execute(store: Store, name: Operation, input: unknown, actor: Actor, direct = false) {
  if (actor !== 'owner' && !canProduce(name)) fail('FORBIDDEN', 'Недостаточно прав для этой операции')
  const transaction = store.db.transaction(() => {
    if (direct && (name === 'list_assistant_events' || name === 'get_assistant_event')) return directEvents(store.db, name, input)
    const result = operations[name].run(store, input, actor)
    if (name === 'get_item_v2') {
      const id = (result as { item: { id: string } }).item.id
      return { ...result, experiments: experimentLinksForItem(store.db, id) }
    }
    return result
  })
  return routes[name].method === 'GET' ? transaction.deferred() : transaction.immediate()
}
