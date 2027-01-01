import { useId, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { checkpoints, sources, type Format } from '@blog/shared'
import { formatName } from './labels'
import { v2 } from './v2'
import s from './Analytics.module.scss'

export type Source = typeof sources[number]
export type Checkpoint = typeof checkpoints[number]
export const sourceName: Record<Source, string> = {
  manual: 'Вручную', instagram_insights: 'Instagram Insights', public: 'Открытые данные',
  vidiq_owner: 'vidIQ · владелец', other: 'Другой',
}
export const pointName: Record<Checkpoint, string> = {
  h24: '24 ч', h72: '72 ч', d7: '7 дней', custom: 'Вне окон',
}
export const windows = { h24: [24, 6], h72: [72, 12], d7: [168, 24] } as const
export const formatLabel = (format: Format | null) => format ? formatName[format] : 'Без формата'

export const metrics = {
  views: 'Просмотры', reach: 'Охват', likes: 'Лайки', comments: 'Комментарии', shares: 'Репосты',
  saves: 'Сохранения', follows: 'Подписки', profileVisits: 'Визиты в профиль',
  nonFollowerReach: 'Охват неподписчиков', followerReach: 'Охват подписчиков',
  nonFollowerReachPct: 'Неподписчики в охвате, %', totalWatchTimeMs: 'Время просмотра, мс',
  avgWatchTimeMs: 'Среднее время, мс', durationSec: 'Длительность, с',
  avgWatchedPct: 'Средний просмотр, %', skipRatePct: 'Пропуски, %',
}
export const accountMetrics = {
  followers: 'Подписчики', following: 'Подписки', postCount: 'Публикации всего',
  views: 'Просмотры', reach: 'Охват', interactions: 'Взаимодействия',
  gainedFollowers: 'Новые подписчики', lostFollowers: 'Отписки',
}
export type Metric = keyof typeof metrics
export const metricKeys = Object.keys(metrics) as Metric[]
export const accountKeys = Object.keys(accountMetrics) as (keyof typeof accountMetrics)[]

type Capture = { id: string; source: Source; capturedAt: string; sourceRef: string | null }
export type Snapshot = Capture & Record<Metric, number | null> & {
  itemId: string; checkpoint: Checkpoint; publishedAt: string; ageMinutes: number
  qualityNote: string | null; isPossibleTrial: boolean | null
}
export type AccountSnapshot = Capture & Record<keyof typeof accountMetrics, number | null> & {
  accountHandle: string | null; accountId: string; periodStart: string | null; periodEnd: string | null
}

const numbers = new Intl.NumberFormat('ru', { maximumFractionDigits: 20 })
export const exact = (n: number | null | undefined) => n == null ? '—' : numbers.format(n)
export function utc(value?: string | null) {
  if (!value) return '—'
  const [day, time] = value.split('T')
  return `${day.split('-').reverse().join('.')} ${time.replace(/(\.000)?Z$/, '')} UTC`
}
export function age(minutes: number) {
  const hours = Math.floor(minutes / 60)
  return [hours && `${hours} ч`, (minutes % 60 !== 0 || !hours) && `${exact(minutes % 60)} мин`].filter(Boolean).join(' ')
}
export function SourceOptions() {
  return sources.map(key => <option key={key} value={key}>{sourceName[key]}</option>)
}
export function PointOptions() {
  return checkpoints.map(key => <option key={key} value={key}>{pointName[key]}</option>)
}
export function Original({ url }: { url?: string | null }) {
  return url && /^https?:\/\//i.test(url) ? <a href={url} target="_blank" rel="noreferrer">Оригинал ↗</a> : null
}
export function Status({ query }: { query: { isPending: boolean; error: Error | null; refetch: () => unknown } }) {
  if (query.error) return <p role="alert">{query.error.message} <button type="button" className={s.link} onClick={() => query.refetch()}>Повторить</button></p>
  return query.isPending ? <p role="status" className={s.muted}>Загрузка…</p> : null
}

export function useHistory<T extends Capture>(name: string, scope: object) {
  const owner = useId()
  const [from, setFrom] = useState('')
  const [to, setTo] = useState('')
  const filtered = !!(from || to)
  const valid = !from || !to || from <= to
  const reset = () => { setFrom(''); setTo('') }
  const input = { ...scope, ...(from && { capturedFrom: `${from}T00:00:00.000Z` }), ...(to && { capturedTo: `${to}T23:59:59.999Z` }) }
  const query = useInfiniteQuery({
    enabled: valid,
    queryKey: ['v2', name, 'history', input],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => v2<{ snapshots: T[]; nextCursor: string | null }>(name, {
      ...input, limit: 50, ...(pageParam && { cursor: pageParam }),
    }),
    getNextPageParam: page => page.nextCursor,
  })
  const records = query.data?.pages.flatMap(page => page.snapshots) ?? []
  records.sort((a, b) => Date.parse(b.capturedAt) - Date.parse(a.capturedAt))
  const more = query.hasNextPage && <button type="button" className={s.button} disabled={query.isFetching}
    onClick={() => query.fetchNextPage()}>{query.isFetchingNextPage ? 'Загрузка…' : 'Показать более ранние замеры'}</button>
  const controls = <>
    <details className={s.disclosure}>
      <summary>Даты замеров · UTC{filtered && ` · ${from || '…'} — ${to || '…'}`}</summary>
      <div className={s.fields}>
        <label>С даты<input type="date" form={owner} value={from} onChange={e => setFrom(e.target.value)}/></label>
        <label>По дату<input type="date" form={owner} value={to} onChange={e => setTo(e.target.value)}/></label>
        {filtered && <button type="button" className={s.link} onClick={reset}>Все даты</button>}
      </div>
    </details>
    {valid ? <Status query={query}/> : <p role="alert">Начало периода позже окончания.</p>}
  </>
  return { query, records, more, controls, filtered, reset, valid }
}

export function Bar({ value, max }: { value: number | null; max: number }) {
  return <div className={s.bar} aria-hidden="true">{value != null && max > 0 && <i style={{ width: `${100 * value / max}%` }}/>}</div>
}
