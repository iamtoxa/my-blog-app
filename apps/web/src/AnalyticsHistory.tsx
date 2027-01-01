import { useState } from 'react'
import { Plus } from 'lucide-react'
import { sources } from '@blog/shared'
import { MeasurementEntry } from './AnalyticsEntry'
import {
  age, Bar, exact, metricKeys, metrics, PointOptions, pointName, sourceName, SourceOptions, useHistory, utc,
  type Checkpoint, type Metric, type Snapshot, type Source,
} from './AnalyticsShared'
import s from './Analytics.module.scss'

export function MetricPicker({ keys, change }: { keys: Metric[]; change: (keys: Metric[]) => void }) {
  return <details className={s.disclosure}>
    <summary>Показатели · {keys.length}</summary>
    <div className={s.fields}>{metricKeys.map(key => <label className={s.check} key={key}>
      <input type="checkbox" checked={keys.includes(key)} onChange={e => change(e.target.checked ? [...keys, key] : keys.filter(k => k !== key))}/>{metrics[key]}
    </label>)}</div>
  </details>
}

export function Readings({ snapshot, keys }: { snapshot: Snapshot; keys: Metric[] }) {
  return <>
    <dl className={s.readings}>{keys.map(key => <div key={key}><dt>{metrics[key]}</dt><dd>{exact(snapshot[key])}</dd></div>)}</dl>
    {snapshot.isPossibleTrial != null && <p className={s.muted}>Возможный пробный показ: {snapshot.isPossibleTrial ? 'да' : 'нет'}</p>}
    {snapshot.qualityNote && <p className={s.note}>{snapshot.qualityNote}</p>}
    {snapshot.sourceRef && <p className={s.muted}>Отчёт: {snapshot.sourceRef}</p>}
  </>
}

function History({ itemId }: { itemId: string }) {
  const [source, setSource] = useState<Source | ''>('')
  const [checkpoint, setPoint] = useState<Checkpoint | ''>('')

  const [chart, setChart] = useState<Metric>('views')
  const [visible, setVisible] = useState<Metric[]>(['views', 'reach', 'likes', 'comments', 'saves', 'shares'])
  const { query, records, more, controls, filtered, reset, valid } = useHistory<Snapshot>('list_publication_snapshots', {
    itemId, ...(source && { source }), ...(checkpoint && { checkpoint }),
  })
  return <section className={`${s.root} ${s.stack}`} aria-label="Замеры публикации">
    <details className={s.disclosure}>
      <summary><Plus/>Добавить замер</summary>
      <MeasurementEntry itemId={itemId} source={source} onSaved={() => { setSource(''); setPoint(''); reset() }}/>
    </details>
    <div className={s.fields}>
      <label>Источник<select value={source} onChange={e => setSource(e.target.value as Source | '')}><option value="">Все раздельно</option><SourceOptions/></select></label>
      <label>Контрольная точка<select value={checkpoint} onChange={e => setPoint(e.target.value as Checkpoint | '')}><option value="">Все замеры</option><PointOptions/></select></label>
    </div>
    {controls}
    <button className={s.link} type="button" disabled={!valid || query.isFetching} onClick={() => query.refetch()}>Обновить историю</button>
    {query.isSuccess && !records.length && <p className={s.muted}>{source || checkpoint || filtered ? 'Для этого фильтра нет замеров.' : 'Замеров пока нет. Добавьте первый по данным отчёта.'}</p>}
    {!!records.length && <>
      <div className={s.fields}>
        <label>На графике<select value={chart} onChange={e => setChart(e.target.value as Metric)}>
          {metricKeys.map(key => <option value={key} key={key}>{metrics[key]}</option>)}
        </select></label>
        <MetricPicker keys={visible} change={setVisible}/>
      </div>
      <p className={s.muted}>Сначала новые. У каждого источника своя шкала. Прочерк — нет данных.</p>
      {sources.map(key => {
        const history = records.filter(record => record.source === key)
        if (!history.length) return null
        const max = Math.max(...history.map(record => record[chart] ?? 0))
        return <section key={key} className={s.stack}>
          <h3>{sourceName[key]} · {history.length}</h3>
          {history.map(record => <article key={record.id} className={s.row}>
            <div className={s.line}><strong>{utc(record.capturedAt)}</strong><span className={s.tag}>{pointName[record.checkpoint]}</span></div>
            <p className={s.muted}>Возраст при замере: {age(record.ageMinutes)}</p>
            <div className={s.line}>{metrics[chart]}<strong>{exact(record[chart])}</strong></div>
            <Bar value={record[chart]} max={max}/>
            <Readings snapshot={record} keys={visible.filter(k => k !== chart)}/>
          </article>)}
        </section>
      })}
      {more}
    </>}
  </section>
}

export function PublicationMetrics({ itemId }: { itemId: string }) {
  return <History key={itemId} itemId={itemId}/>
}
