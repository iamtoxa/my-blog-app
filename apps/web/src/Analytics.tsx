import { useId, useState } from 'react'
import { create } from 'zustand'
import { Download } from 'lucide-react'
import { channels, type Channel, type Settings, type Topic } from '@blog/shared'
import { channelName } from './model'
import { useV2 } from './v2'
import { Account } from './AnalyticsAccount'
import { MediaEntry } from './AnalyticsEntry'
import { QueuePanel } from './AnalyticsQueue'
import { initialSlice, Results, type Group, type Summary } from './AnalyticsResults'
import { PointOptions, SourceOptions, Status, utc, type Checkpoint, type Source } from './AnalyticsShared'
import s from './Analytics.module.scss'

export { PublicationMetrics } from './AnalyticsHistory'

type Filters = typeof initialSlice & {
  platform: Channel; accountId: string; dateFrom: string; dateTo: string
  groupBy: Group; source: Source | ''; checkpoint: Checkpoint | ''
}
const usePreferences = create<{ filters?: Filters }>(() => ({}))
function defaults(settings: Settings): Filters {
  const dateTo = new Intl.DateTimeFormat('sv-SE', { timeZone: settings.timezone }).format(new Date())
  const month = new Date(Date.parse(dateTo) - 29 * 86400000).toISOString().slice(0, 10)
  const start = settings.officialStartDate
  return { ...initialSlice, platform: 'instagram', accountId: '', dateTo, dateFrom: start > month && start <= dateTo ? start : month,
    groupBy: 'format', source: '', checkpoint: '' }
}

function AccountFilter({ accountId, apply, rows }: { accountId: string; apply: (id: string) => void; rows: Summary['rows'] }) {
  const [value, setValue] = useState(accountId)
  const list = useId()
  const accounts = new Map<string, string>()
  for (const { item } of rows) if (item.externalAccountId) accounts.set(item.externalAccountId, item.externalAccountHandle ?? '')
  return <div className={s.accountFilter}>
    <label>ID аккаунта<input list={list} maxLength={255} value={value} onChange={e => setValue(e.target.value)} placeholder="Все аккаунты"
      onKeyDown={e => { if (e.key === 'Enter') { e.preventDefault(); apply(value.trim()) } }}/></label>
    <datalist id={list}>{Array.from(accounts, ([id, handle]) => <option key={id} value={id}>{handle}</option>)}</datalist>
    {value.trim() !== accountId ? <button className={s.button} type="button" onClick={() => apply(value.trim())}>Применить</button>
      : accountId && <button className={s.button} type="button" onClick={() => apply('')}>Все</button>}
  </div>
}

function Dashboard({ settings }: { settings: Settings }) {
  const filters = usePreferences(state => state.filters) ?? defaults(settings)
  const update = (patch: Partial<Filters>) => usePreferences.setState({ filters: { ...filters, ...patch } })
  const { platform, accountId, dateFrom, dateTo, groupBy, source, checkpoint } = filters
  const scope = JSON.stringify([platform, accountId])
  const valid = !!dateFrom && !!dateTo && dateFrom <= dateTo
  const topics = useV2<{ topics: Topic[] }>('list_topics', { includeArchived: true })
  const summary = useV2<Summary>('get_analytics_summary', {
    platform, dateFrom, dateTo, groupBy, ...(accountId && { accountId }), ...(source && { source }), ...(checkpoint && { checkpoint }),
  }, valid)
  const data = valid ? summary.data : undefined
  const rows = data?.rows ?? []
  return <div className={`${s.root} ${s.dashboard}`}>
    <div className={s.line}><h1>Аналитика</h1><button type="button" className={s.link} onClick={() => update(defaults(settings))}>Сбросить фильтры</button></div>
    <section className={`${s.panel} ${s.stack}`} aria-label="Параметры отчёта">
      <div className={s.fields}>
        <label>Площадка<select value={platform} onChange={e => update({ platform: e.target.value as Channel, accountId: '' })}>
          {channels.map(c => <option value={c} key={c}>{channelName[c]}</option>)}
        </select></label>
        <AccountFilter key={scope} accountId={accountId} rows={rows} apply={id => update({ accountId: id })}/>
        <label>С даты<input type="date" value={dateFrom} max={dateTo} onChange={e => update({ dateFrom: e.target.value })}/></label>
        <label>По дату<input type="date" value={dateTo} min={dateFrom} onChange={e => update({ dateTo: e.target.value })}/></label>
        <label>Источник<select value={source} onChange={e => update({ source: e.target.value as Source | '' })}><option value="">Автовыбор одного</option><SourceOptions/></select></label>
        <label>Срез<select value={checkpoint} onChange={e => update({ checkpoint: e.target.value as Checkpoint | '' })}><option value="">Последний замер</option><PointOptions/></select></label>
        <label>Группировка<select value={groupBy} onChange={e => update({ groupBy: e.target.value as Group })}><option value="format">По формату</option><option value="topic">По теме</option><option value="none">Без группировки</option></select></label>
      </div>
      <p className={s.muted}>Даты выхода включительно · {settings.timezone}. {!accountId && 'Для статистики и замеров аккаунта укажите его ID, а не имя.'}</p>
      {!valid && <p role="alert">Укажите обе даты по порядку.</p>}
      {data?.method && <details className={s.disclosure}><summary>Границы и метод расчёта</summary><p>{utc(data.periodStart)} — {utc(data.periodEnd)}</p><p className={s.muted}>{data.method}</p></details>}
    </section>
    <details className={`${s.panel} ${s.disclosure}`}>
      <summary><Download/>Импорт публикации</summary>
      <MediaEntry platform={platform} accountId={accountId}/>
    </details>
    <QueuePanel key={scope} platform={platform} accountId={accountId} titles={new Map(rows.map(({ item }) => [item.id, item.title]))}/>
    {valid && <Status query={summary}/>}
    {valid && accountId && <Account key={scope} platform={platform} accountId={accountId} source={source || data?.source || ''}
      dateFrom={dateFrom} dateTo={dateTo} timezone={settings.timezone} summary={data?.account}/>}
    <Status query={topics}/>
    {data && <Results data={data} checkpoint={checkpoint} groupBy={groupBy} topics={topics.data?.topics ?? []} filters={filters} update={update}/>}
  </div>
}

export function Analytics() {
  const settings = useV2<{ settings: Settings }>('get_blog_settings')
  return <><Status query={settings}/>{settings.data && <Dashboard settings={settings.data.settings}/>}</>
}
