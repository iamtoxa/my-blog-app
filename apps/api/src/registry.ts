import { canProduce, routes, type Operation, type Actor } from '@blog/shared'
import { core } from './core'
import { assistant } from './assistant'
import { artifacts } from './artifacts'
import { analytics, initAnalytics } from './analytics'
import { experiments, experimentLinksForItem, initExperiments } from './experiments'
import type { Store } from './store'
import { fail } from './domain'

export const operations = { ...core, ...analytics, ...experiments, ...assistant, ...artifacts } satisfies Record<Operation, unknown>
export function initialize(store: Store) {
  store.db.transaction(() => {
    initAnalytics(store.db)
    initExperiments(store.db)
  }).immediate()
}
export function execute(store: Store, name: Operation, input: unknown, actor: Actor) {
  if (actor !== 'owner' && !canProduce(name)) fail('FORBIDDEN', 'Недостаточно прав для этой операции')
  const transaction = store.db.transaction(() => {
    const result = operations[name].run(store, input, actor)
    if (name === 'get_item_v2') {
      const id = (result as { item: { id: string } }).item.id
      return { ...result, experiments: experimentLinksForItem(store.db, id) }
    }
    return result
  })
  return routes[name].method === 'GET' ? transaction.deferred() : transaction.immediate()
}
