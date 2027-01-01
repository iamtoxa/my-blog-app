import { useState } from 'react'
import { Plus } from 'lucide-react'
import { sources, type Channel } from '@blog/shared'
import { MeasurementEntry } from './AnalyticsEntry'
import type { Summary } from './AnalyticsResults'
import { accountKeys, accountMetrics, exact, sourceName, useHistory, utc, type AccountSnapshot, type Source } from './AnalyticsShared'
import s from './Analytics.module.scss'

type Range = { dateFrom: string; dateTo: string; timezone: string; summary?: Summary['account'] }
type Props = Range & { platform: Channel; accountId: string; source: Source | '' }

function interval(record: AccountSnapshot) {
  const { periodStart, periodEnd } = record
  if (!periodStart && !periodEnd) return 0
  if (!periodStart || !periodEnd) return NaN
  const duration = Date.parse(periodEnd) - Date.parse(periodStart)
  return duration > 0 ? duration : NaN
}

// The API uses a half-open interval of local dates, not a fixed number of UTC hours.
function matchesRange(record: AccountSnapshot, day: Intl.DateTimeFormat, range: Range) {
  if (!record.periodStart || !record.periodEnd) return false
  const from = Date.parse(record.periodStart)
  const end = Date.parse(record.periodEnd)
  if (day.format(from) !== range.dateFrom || day.format(from - 1) === range.dateFrom) return false
  return day.format(end - 1) === range.dateTo && day.format(end) !== range.dateTo
}

function period(record: AccountSnapshot) {
  return record.periodStart || record.periodEnd ? `${utc(record.periodStart)} — ${utc(record.periodEnd)}` : 'На момент замера'
}
function change(current: number | null, previous: number | null) {
  if (current == null || previous == null) return '—'
  return `${current > previous ? '+' : ''}${exact(current - previous)}`
}

function AccountSeries({ records, range }: { records: AccountSnapshot[]; range: Range }) {
  const [selectedId, select] = useState('')
  const day = new Intl.DateTimeFormat('sv-SE', { timeZone: range.timezone })
  const summary = range.summary?.source === records[0].source ? range.summary : null
  const report = summary?.period ?? records.find(r => matchesRange(r, day, range))
  const latest = summary?.current ?? records.find(r => {
    const date = day.format(Date.parse(r.capturedAt))
    return interval(r) === 0 && r.followers != null && date >= range.dateFrom && date <= range.dateTo
  })
  function before(record: AccountSnapshot) {
    return records.filter(other => Date.parse(other.capturedAt) < Date.parse(record.capturedAt) && interval(other) === interval(record))
  }
  const prior = summary?.previous ?? (latest && before(latest).find(r => r.followers != null))
  const selected = records.find(r => r.id === selectedId) ?? records[0]
  const previous = before(selected)[0]
  return <section className={s.stack}>
    <h3>{sourceName[records[0].source]} {records[0].accountHandle}</h3>
    <dl className={s.kpis}>
      <div><dt>Подписчики</dt><dd>{exact(latest?.followers)}</dd>{latest && <small>{utc(latest.capturedAt)}</small>}</div>
      <div><dt>Изменение</dt><dd>{prior && latest ? change(latest.followers, prior.followers) : '—'}</dd><small>{prior ? `К ${utc(prior.capturedAt)}` : 'Нет сравнимого замера'}</small></div>
      <div><dt>Просмотры за период</dt><dd>{exact(report?.views)}</dd></div>
      <div><dt>Охват за период</dt><dd>{exact(report?.reach)}</dd></div>
    </dl>
    <p className={s.muted}>{report ? `Отчёт: ${period(report)} · замер ${utc(report.capturedAt)}` : 'Среди загруженных замеров нет отчёта с точными границами выбранного периода. Охваты не суммируются.'}</p>
    <details className={s.disclosure}>
      <summary>Сравнить замеры · {records.length}</summary>
      <div className={s.stack}>
        <label>Замер<select value={selected.id} onChange={e => select(e.target.value)}>{records.map(record => <option key={record.id} value={record.id}>{utc(record.capturedAt)} · {period(record)}</option>)}</select></label>
        <p>А · {utc(selected.capturedAt)} · {period(selected)}{selected.sourceRef && ` · ${selected.sourceRef}`}</p>
        {previous ? <p>Б · {utc(previous.capturedAt)} · {period(previous)}{previous.sourceRef && ` · ${previous.sourceRef}`}</p> : <p className={s.muted}>Нет более раннего замера того же типа и длительности.</p>}
        <table className={s.table}>
          <thead><tr><th>Метрика</th><th>А</th><th>Б</th><th>А − Б</th></tr></thead>
          <tbody>{accountKeys.map(key => <tr key={key}>
            <th scope="row">{accountMetrics[key]}</th><td>{exact(selected[key])}</td><td>{exact(previous?.[key])}</td>
            <td>{previous && (interval(selected) > 0 || ['followers', 'following', 'postCount'].includes(key)) ? change(selected[key], previous[key]) : '—'}</td>
          </tr>)}</tbody>
        </table>
      </div>
    </details>
  </section>
}

export function Account({ platform, accountId, source, ...range }: Props) {
  const { query, records, more, controls, filtered, reset, valid } = useHistory<AccountSnapshot>('list_account_snapshots', {
    platform, accountId, ...(source && { source }),
  })
  return <section className={`${s.panel} ${s.stack}`}>
    <div className={s.line}><h2>Аккаунт · {accountId}</h2><button type="button" className={s.link} disabled={!valid || query.isFetching} onClick={() => query.refetch()}>Обновить</button></div>
    <p className={s.muted}>Подписчики — последний точечный замер в выбранные даты. Просмотры и охват — только за точный интервал отчёта, без фильтров публикаций.</p>
    {controls}
    {query.isSuccess && !records.length && <p className={s.muted}>Нет замеров аккаунта для выбранных фильтров.</p>}
    {sources.map(key => {
      const series = records.filter(r => r.source === key)
      return series.length ? <AccountSeries key={key} records={series} range={filtered ? { ...range, summary: null } : range}/> : null
    })}
    {more}
    <details className={s.disclosure}>
      <summary><Plus/>Замер аккаунта</summary>
      <p className={s.muted}>Для отчёта укажите начало первого дня и начало следующего за последним днём по времени блога, переведённые в UTC.</p>
      <MeasurementEntry platform={platform} accountId={accountId} source={source} onSaved={reset}/>
    </details>
  </section>
}
