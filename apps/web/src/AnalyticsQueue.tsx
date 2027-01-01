import { useState } from 'react'
import { Clock3 } from 'lucide-react'
import type { Channel } from '@blog/shared'
import { useV2 } from './v2'
import { age, Original, pointName, Status, utc, type Checkpoint } from './AnalyticsShared'
import { PublicationMetrics } from './AnalyticsHistory'
import s from './Analytics.module.scss'

type Due = {
  itemId: string; checkpoint: Checkpoint; dueAt: string; overdueMinutes: number; permalink: string | null
  missed: boolean; windowStart: string; windowEnd: string
}
type Queue = { due: Due[]; nextCursor: string | null; asOf: string }

export function Inspect({ itemId }: { itemId: string }) {
  const [open, toggle] = useState(false)
  return <div className={s.stack}>
    <button className={s.link} type="button" aria-expanded={open} onClick={() => toggle(!open)}>{open ? 'Свернуть историю' : 'История и новый замер'}</button>
    {open && <PublicationMetrics itemId={itemId}/>}
  </div>
}

export function QueuePanel({ platform, accountId, titles }: { platform: Channel; accountId: string; titles: Map<string, string> }) {
  const [asOf, setAsOf] = useState('')
  const [horizonHours, horizon] = useState(24)
  const [includeOverdue, overdue] = useState(false)
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1)
  const query = useV2<Queue>('list_due_checkpoints', {
    platform, ...(accountId && { accountId }), ...(asOf && { asOf: new Date(`${asOf}Z`).toISOString() }),
    horizonHours, includeOverdue, limit: 15, ...(cursor && { cursor }),
  })
  const next = query.data?.nextCursor
  return <details className={`${s.panel} ${s.disclosure}`}>
    <summary><Clock3/>Очередь замеров {query.data && `· ${query.data.due.length}${next ? '+' : ''}`}</summary>
    <div className={s.stack}>
      <p className={s.muted}>Для выбранной площадки и аккаунта, независимо от дат публикации и источника. {query.data && `Расчёт на ${utc(query.data.asOf)}.`}</p>
      <div className={s.line}>
        <label>На момент · UTC (по умолчанию сейчас)<input type="datetime-local" step="1" value={asOf} onChange={e => { setAsOf(e.target.value); setCursors([]) }}/></label>
        <label>Окна замеров<select value={horizonHours} onChange={e => { horizon(Number(e.target.value)); setCursors([]) }}>
          <option value={0}>Открытые</option><option value={24}>Ближайшие сутки</option><option value={72}>Три дня</option><option value={168}>Неделя</option>
        </select></label>
        <label className={s.check}><input type="checkbox" checked={includeOverdue} onChange={e => { overdue(e.target.checked); setCursors([]) }}/>Включить пропущенные</label>
        <button type="button" className={s.link} disabled={query.isFetching} onClick={() => cursor ? setCursors([]) : query.refetch()}>Обновить</button>
      </div>
      <Status query={query}/>
      {query.isSuccess && !query.data.due.length && <p className={s.muted}>На этом горизонте нет ожидаемых замеров.</p>}
      {query.data?.due.map(due => <article key={`${due.itemId}:${due.checkpoint}`} className={s.row}>
        <div className={s.line}><strong>{titles.get(due.itemId) ?? due.itemId}</strong><Original url={due.permalink}/></div>
        <div className={s.line}><span className={s.tag}>{pointName[due.checkpoint]}</span>План: {utc(due.dueAt)}</div>
        {due.windowStart && <p className={s.muted}>Окно: {utc(due.windowStart)} — {utc(due.windowEnd)}</p>}
        {due.overdueMinutes > 0 && <p className={s.note}>После планового времени: {age(due.overdueMinutes)}. {due.missed && 'Окно пропущено. Поздний замер не заменит его.'}</p>}
        <Inspect itemId={due.itemId}/>
      </article>)}
      <div className={s.line}>
        {cursor && <button className={s.button} type="button" onClick={() => setCursors(cursors.slice(0, -1))}>Назад</button>}
        {next && <button className={s.button} type="button" onClick={() => setCursors([...cursors, next])}>Дальше</button>}
      </div>
    </div>
  </details>
}
