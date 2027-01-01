import { useId, useState, type ReactNode } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { SlidersHorizontal } from 'lucide-react'
import { channels, decisions, formats, priorities, stages, statuses, type CardSummary, type Settings, type Topic } from '@blog/shared'
import { channelName, criteria, emptyCriteria, statusName, useUI, type Criteria } from './model'
import { decisionName, formatName, priorityName, stageName } from './labels'
import { v2 } from './v2'
import s from './App.module.scss'
import w from './Workspace.module.scss'

export type PlanningProps = { settings: Settings; topics: Topic[]; filters: Criteria }
export type CardPage = { items: CardSummary[]; nextCursor: string | null }
export function useCards(input: object, limit = 36) {
  const query = useInfiniteQuery({
    queryKey: ['v2', 'card-pages', input, limit], refetchInterval: 30000,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam }) => v2<CardPage>('list_items_v2', { ...input, limit, cursor: pageParam }),
    getNextPageParam: page => page.nextCursor,
  })
  const items = query.data?.pages.flatMap(page => page.items) ?? []
  return { ...query, items }
}

type Query = { error: Error | null; isPending: boolean; refetch: () => unknown }
export function QueryStatus({ query, loading = 'Загрузка…' }: { query: Query; loading?: string }) {
  if (query.error) return <p role="alert">{query.error.message} <button className={s.button} onClick={() => query.refetch()}>Повторить</button></p>
  return query.isPending ? <p role="status" className={s.hint}>{loading}</p> : null
}
export function More({ query }: { query: ReturnType<typeof useCards> }) {
  return query.hasNextPage && <button className={`${s.button} ${w.more}`} disabled={query.isFetching}
    onClick={() => query.fetchNextPage()}>{query.isFetchingNextPage ? 'Загрузка…' : 'Показать ещё'}</button>
}

function Field<T extends string>({ label, value, options, names, select }: {
  label: string; value: T | ''; options: readonly T[]; names: Record<T, string>; select: (value: T | '') => void
}) {
  return <label>{label}<select value={value} onChange={e => select(e.target.value as T | '')}>
    <option value="">Все</option>{options.map(key => <option key={key} value={key}>{names[key]}</option>)}
  </select></label>
}
export function Toolbar({ heading, children, topics }: { heading: ReactNode; children: ReactNode; topics: Topic[] }) {
  const state = useUI()
  const { page, section, channel, format, status, topicId, decision, productionStage, priority, set } = state
  const [open, toggle] = useState(false)
  const id = useId()
  const count = Object.keys(criteria(state)).length
  const active = page === 'ideas' && section === 'active'
  const fixedDecision = page === 'ideas' && (section === 'rejected' || section === 'deferred')
  return <>
    <div className={s.toolbar}>
      {heading}
      <div className={s.actions}>
        <button aria-expanded={open} aria-controls={id} data-active={count > 0} title="Фильтры" className={s.button} onClick={() => toggle(!open)}>
          <SlidersHorizontal/><span>Фильтры{count > 0 && ` · ${count}`}</span>
        </button>
        {children}
      </div>
    </div>
    <div className={w.filters} id={id} hidden={!open}>
      <Field label="Площадка" value={channel} options={channels} names={channelName} select={channel => set({ channel })}/>
      <Field label="Стадия" value={productionStage} options={stages} names={stageName} select={productionStage => set({ productionStage })}/>
      <Field label="Формат" value={format} options={formats} names={formatName} select={format => set({ format })}/>
      <label>Направление<select value={topicId} onChange={e => set({ topicId: e.target.value })}>
        <option value="">Все</option>{topics.map(t => <option key={t.id} value={t.id}>{t.name}{t.archivedAt && ' · архив'}</option>)}
      </select></label>
      <Field label="Приоритет" value={priority} options={priorities} names={priorityName} select={priority => set({ priority })}/>
      {!fixedDecision && <Field label="Решение" value={decision} options={active ? decisions.filter(d => d !== 'deferred' && d !== 'rejected') : decisions}
        names={decisionName} select={decision => set({ decision })}/>}
      {(page !== 'ideas' || section === 'archive') && <Field label="Статус" value={status} options={statuses} names={statusName} select={status => set({ status })}/>}
      <button className={s.textButton} onClick={() => set(emptyCriteria)}>Сбросить фильтры</button>
    </div>
  </>
}

export function Details({ item, topics, rating = false, compact = false }: { item: CardSummary; topics: Topic[]; rating?: boolean; compact?: boolean }) {
  const topic = topics.find(t => t.id === item.topicId)
  return <span className={w.details}>
    {item.format && <span>{formatName[item.format]}</span>}
    {topic && <span>{topic.name}</span>}
    {item.priority && <span data-priority={item.priority}>Приоритет: {priorityName[item.priority]}</span>}
    {item.productionStage ? <span>{stageName[item.productionStage]}</span> : !compact && <span>Стадия не определена</span>}
    {item.decision && <span>{decisionName[item.decision]}</span>}
    {rating && item.authorRating !== null && <span>Оценка: {item.authorRating}/10</span>}
  </span>
}

export function Fact({ item, settings }: { item: CardSummary; settings: Settings }) {
  if (item.status !== 'published') return null
  return <span className={w.fact}>Факт: {item.publishedAt ? <time dateTime={item.publishedAt} title={settings.timezone}>
    {new Date(item.publishedAt).toLocaleString('ru', { dateStyle: 'short', timeStyle: 'short', timeZone: settings.timezone })}
  </time> : 'время неизвестно'}</span>
}
