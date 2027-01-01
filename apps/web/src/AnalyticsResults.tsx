import { useState } from 'react'
import { formats, type Card, type Topic } from '@blog/shared'
import { MetricPicker, Readings } from './AnalyticsHistory'
import { Inspect } from './AnalyticsQueue'
import {
  age, Bar, exact, formatLabel, metrics, metricKeys, Original, pointName, sourceName, utc, windows,
  type AccountSnapshot, type Checkpoint, type Metric, type Snapshot, type Source,
} from './AnalyticsShared'
import s from './Analytics.module.scss'

const experiments: Record<string, string> = { draft: 'Черновик', active: 'Идёт', concluded: 'Завершён', cancelled: 'Отменён' }
type Row = {
  item: Pick<Card, 'id' | 'title' | 'format' | 'topicId' | 'publishedAt' | 'permalink' | 'externalAccountId' | 'externalAccountHandle'> & {
    localDate?: string | null; topicName?: string | null
  }
  snapshot: Snapshot | null; experimentStatuses: string[]
}
type Stats = { sampleSize: number; missingCount: number; totals: Partial<Record<Metric, number | null>>; reason?: string | null }
export type Summary = Stats & {
  rows: Row[]; groups: (Stats & { key: string | null })[]; warnings: string[]; source?: Source | null
  account?: { source: Source | null; current: AccountSnapshot | null; previous: AccountSnapshot | null; period: AccountSnapshot | null } | null
  periodStart?: string; periodEnd?: string; method?: string
}
export const initialSlice = { format: '', topic: '', experiment: '', search: '', order: 'publishedAt', ascending: false }
type Slice = typeof initialSlice
export type Group = 'format' | 'topic' | 'none'
type ResultsProps = {
  data: Summary; checkpoint: Checkpoint | ''; groupBy: Group; topics: Topic[]; filters: Slice
  update: (patch: Partial<Slice>) => void
}

function ratio(n: number | null, views: number | null) {
  return !views || n == null ? '—' : `${exact(n)} / ${exact(views)} (${(100 * n / views).toLocaleString('ru', { maximumFractionDigits: 3 })} %)`
}
function Publication({ row: { item, snapshot, experimentStatuses }, visible, ratios, topic }: {
  row: Row; visible: Metric[]; ratios: boolean; topic: string
}) {
  return <article className={s.row}>
    <div className={s.post}>
      <div className={s.stack}>
        <div className={s.line}><h3>{item.title}</h3><Original url={item.permalink}/></div>
        <p className={s.muted}>{formatLabel(item.format)} · {topic} {item.externalAccountHandle || item.externalAccountId}</p>
        <p>{item.publishedAt ? `Вышла ${utc(item.publishedAt)}` : `Дата в плане: ${item.localDate ?? '—'} · Время выхода не подтверждено`}</p>
        {!!experimentStatuses.length && <p className={s.muted}>Эксперименты: {experimentStatuses.map(key => experiments[key] ?? key).join(', ')}</p>}
      </div>
      {snapshot ? <div className={s.stack}>
        <div className={s.line}><strong>{sourceName[snapshot.source]}</strong><span className={s.tag}>{pointName[snapshot.checkpoint]} · возраст {age(snapshot.ageMinutes)}</span></div>
        <p className={s.muted}>Замер {utc(snapshot.capturedAt)}</p>
        <Readings snapshot={snapshot} keys={visible}/>
        {ratios && <p className={s.muted}>Сохранения / просмотры: {ratio(snapshot.saves, snapshot.views)} · Репосты / просмотры: {ratio(snapshot.shares, snapshot.views)}</p>}
      </div> : <p className={s.note}>Нет подходящего замера</p>}
    </div>
    <Inspect itemId={item.id}/>
  </article>
}

const additive = ['views', 'likes', 'saves', 'shares', 'comments', 'follows'] as const
function Breakdown({ rows, data, groupBy, filtered, comparable, topic }: {
  rows: Row[]; data: Summary; groupBy: Group; filtered: boolean; comparable: boolean; topic: (row: Row) => string
}) {
  const [key, choose] = useState<typeof additive[number]>('views')
  const buckets = new Map<string | null, Row[]>()
  for (const row of rows) {
    const id = groupBy === 'format' ? row.item.format : groupBy === 'topic' ? row.item.topicId : 'all'
    const bucket = buckets.get(id) ?? []
    bucket.push(row)
    buckets.set(id, bucket)
  }
  const groups = [...buckets].map(([id, entries]) => {
    const label = groupBy === 'format' ? formatLabel(entries[0].item.format) : groupBy === 'topic' ? topic(entries[0]) : 'Все публикации'
    const server = filtered ? undefined : data.groups.find(g => g.key === id)
    const samples = entries.filter(row => row.snapshot)
    const values = samples.flatMap(row => row.snapshot?.[key] == null ? [] : [row.snapshot[key]])
    const total = !comparable || !values.length ? null : server && key in server.totals ? server.totals[key] ?? null : values.reduce((a, b) => a + b, 0)
    return { id, label, count: entries.length, n: samples.length, known: values.length,
      value: comparable ? total : entries.length, reason: server?.reason }
  }).sort((a, b) => b.count - a.count)
  const max = Math.max(...groups.map(group => group.value ?? 0))
  return <section className={s.stack}>
    <div className={s.line}>
      <h3>{comparable ? 'Сумма известных значений' : 'Количество публикаций'}</h3>
      {comparable && <label>На графике<select value={key} onChange={e => choose(e.target.value as typeof key)}>
        {additive.map(name => <option value={name} key={name}>{metrics[name]}</option>)}
      </select></label>}
    </div>
    {groups.map(group => <div key={group.id ?? 'unknown'} className={s.bucket}>
      <div className={s.line}><strong>{group.label}</strong><b>{exact(group.value)}</b></div>
      <Bar value={group.value} max={max}/>
      <p className={s.muted}>Публикаций: {group.count} · Замеров: {group.n}{comparable && ` · Со значением: ${group.known}`}{group.n < 3 && ' · Мало наблюдений'}{group.reason && ` · ${group.reason}`}</p>
    </div>)}
  </section>
}

export function Results({ data, checkpoint, groupBy, topics, filters, update }: ResultsProps) {
  const [visible, setVisible] = useState<Metric[]>(['views', 'reach', 'likes', 'comments', 'saves', 'shares'])
  const [ratios, setRatios] = useState(false)
  const { search, format, topic, experiment, ascending, order } = filters
  const text = search.trim().toLowerCase()
  const filtered = !!(text || format || topic || experiment)
  const names = new Map(topics.map(t => [t.id, t.name]))
  const topicLabel = ({ item }: Row) => item.topicName ?? (item.topicId ? names.get(item.topicId) ?? item.topicId : 'Без темы')
  const rows = data.rows.filter(row => {
    const { item, experimentStatuses: statuses } = row
    return (!format || (item.format ?? 'none') === format) && (!topic || (item.topicId ?? 'none') === topic)
      && (!experiment || (experiment === 'none' ? !statuses.length : statuses.includes(experiment)))
      && (!text || [item.title, topicLabel(row), item.externalAccountHandle, item.externalAccountId].some(v => v?.toLowerCase().includes(text)))
  })
  const samples = rows.flatMap(row => row.snapshot ? [row.snapshot] : [])
  const sources = new Set(samples.map(record => record.source))
  const source = data.source ?? samples[0]?.source
  const comparable = !!checkpoint && checkpoint !== 'custom' && sources.size === 1 && samples.every(record => record.checkpoint === checkpoint && record.source === source)
  const sort = !comparable && metricKeys.includes(order as Metric) ? 'publishedAt' : order
  function sortValue(row: Row) {
    switch (sort) {
      case 'publishedAt': return row.item.publishedAt ? Date.parse(row.item.publishedAt) : null
      case 'capturedAt': return row.snapshot && Date.parse(row.snapshot.capturedAt)
      case 'age': return row.snapshot?.ageMinutes
      case 'title': return row.item.title
      case 'topic': return topicLabel(row)
      case 'format': return formatLabel(row.item.format)
      default: return row.snapshot?.[sort as Metric]
    }
  }
  rows.sort((a, b) => {
    const x = sortValue(a), y = sortValue(b)
    if (x == null || y == null) return Number(x == null) - Number(y == null)
    return (ascending ? 1 : -1) * (typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y), 'ru'))
  })
  const counts = new Map<string, number>()
  for (const { item } of rows) {
    const label = formatLabel(item.format)
    counts.set(label, (counts.get(label) ?? 0) + 1)
  }
  const missing = rows.length - samples.length
  return <section className={`${s.panel} ${s.stack}`}>
    <div className={s.line}><h2>Публикации · {rows.length}</h2><span className={s.tag}>{checkpoint ? pointName[checkpoint] : 'Последний замер'}{source && sources.size <= 1 && ` · ${sourceName[source]}`}</span></div>
    <div className={s.fields}>
      <label>Поиск<input type="search" value={search} placeholder="Заголовок, тема, аккаунт" onChange={e => update({ search: e.target.value })}/></label>
      <label>Формат<select value={format} onChange={e => update({ format: e.target.value })}>
        <option value="">Все форматы</option>{formats.map(f => <option key={f} value={f}>{formatLabel(f)}</option>)}<option value="none">Без формата</option>
      </select></label>
      <label>Тема<select value={topic} onChange={e => update({ topic: e.target.value })}>
        <option value="">Все темы</option>{topics.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}<option value="none">Без темы</option>
      </select></label>
      <label>Эксперимент<select value={experiment} onChange={e => update({ experiment: e.target.value })}>
        <option value="">Любая стадия</option>{Object.entries(experiments).map(([v, label]) => <option key={v} value={v}>{label}</option>)}<option value="none">Без эксперимента</option>
      </select></label>
    </div>
    {filtered && <button className={s.link} type="button" onClick={() => update(initialSlice)}>Сбросить фильтры публикаций</button>}
    {!rows.length ? <p className={s.muted}>{filtered ? 'Нет публикаций с такими фильтрами.' : 'За этот период публикаций нет. Измените даты или импортируйте публикацию.'}</p> : <>
      <div className={s.tags}>{Array.from(counts, ([name, n]) => <span className={s.tag} key={name}>{name} · {n}</span>)}</div>
      <p>Замеров: {samples.length} из {rows.length} · Отсутствует: {missing}</p>
      <p className={s.muted}>{checkpoint && checkpoint !== 'custom' ? `Окно ±${windows[checkpoint][1]} ч. Берём ближайший к цели замер.` : 'Возраст замеров может различаться. Для сравнения выберите 24 ч, 72 ч или 7 дней.'} Прочерк — нет данных, не ноль.</p>
      {sources.size > 1 && <p className={s.note}>Для сравнения выберите один источник.</p>}
      {!filtered && data.warnings.length > 0 && <ul className={s.note}>{data.warnings.map(w => <li key={w}>{w.replace('qualityNote', 'пометки у публикаций')}</li>)}</ul>}
      {filtered && samples.some(r => r.reach == null || r.saves == null) && <p className={s.note}>Часть внутренней статистики недоступна.</p>}
      <Breakdown rows={rows} data={data} groupBy={groupBy} filtered={filtered} comparable={comparable} topic={topicLabel}/>
      <div className={s.fields}>
        <label>Сортировка<select value={sort} onChange={e => update({ order: e.target.value })}>
          <option value="publishedAt">Дата выхода</option><option value="capturedAt">Дата замера</option><option value="age">Возраст при замере</option>
          <option value="title">Название</option><option value="format">Формат</option><option value="topic">Тема</option>
          {comparable && metricKeys.map(key => <option value={key} key={key}>{metrics[key]}</option>)}
        </select></label>
        <label>Порядок<select value={ascending ? 'asc' : 'desc'} onChange={e => update({ ascending: e.target.value === 'asc' })}><option value="desc">По убыванию</option><option value="asc">По возрастанию</option></select></label>
        <MetricPicker keys={visible} change={setVisible}/>
        <label className={s.check}><input type="checkbox" checked={ratios} onChange={e => setRatios(e.target.checked)}/>Доли от просмотров</label>
      </div>
      {rows.map(row => <Publication key={row.item.id} row={row} visible={visible} ratios={ratios} topic={topicLabel(row)}/>)}
    </>}
  </section>
}
