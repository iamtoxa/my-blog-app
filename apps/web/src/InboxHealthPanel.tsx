import { useQuery } from '@tanstack/react-query'
import { Radio, RefreshCw } from 'lucide-react'
import { ageMinutes, healthOptions, stamp } from './InboxApi'
import app from './App.module.scss'
import settings from './SettingsPage.module.scss'
import s from './Inbox.module.scss'

export function InboxHealthPanel({ timezone }: { timezone: string }) {
  const query = useQuery({ ...healthOptions, refetchInterval: q => q.state.data?.queuedCount ? 5000 : false })
  const { data, dataUpdatedAt } = query
  const date = (value: string | null) => value ? <time dateTime={value}>{stamp(value, timezone)}</time> : 'Пока нет'
  return <section className={settings.panel} aria-labelledby="inbox-health">
    <h2 id="inbox-health"><Radio aria-hidden/>Приём сообщений
      <button className={app.icon} disabled={query.isFetching} aria-label="Обновить состояние очереди" onClick={() => query.refetch()}><RefreshCw/></button>
    </h2>
    {query.isPending && <p role="status">{query.isPaused ? 'Нет связи с сервером.' : 'Проверяем состояние очереди…'}</p>}
    {query.isError && <div role="alert">Не удалось обновить состояние очереди. <button onClick={() => query.refetch()}>Повторить</button></div>}
    {data && <>
      <dl className={s.health}>
        <div><dt>Очередь</dt><dd>{data.queueEnabled ? 'Включена' : 'Выключена'}</dd></div>
        <div><dt>Сигнал</dt><dd>{data.signalEnabled ? 'Включён' : 'Выключен'}</dd></div>
        <div><dt>В очереди</dt><dd>{data.queuedCount}</dd></div>
        <div><dt>Самое долгое ожидание</dt><dd>{data.oldestQueuedAt ? `${ageMinutes(data.oldestQueuedAt, dataUpdatedAt)} мин` : '—'}</dd></div>
        <div><dt>Требуется проверка</dt><dd>{data.needsReviewCount}</dd></div>
        <div><dt>GitHub принял сигнал</dt><dd>{date(data.lastAcceptedAt)}</dd></div>
        <div><dt>Dot взял в работу</dt><dd>{date(data.lastClaimedAt)}</dd></div>
        <div><dt>Последний успешный ответ</dt><dd>{date(data.lastResponseAt)}</dd></div>
      </dl>
      {data.degradedReason && <div role="status" className={s.warning}>Ограничение: {data.degradedReason}</div>}
      <p>Время блога ({timezone}). Принятый сигнал не означает, что Dot уже взял сообщение в работу.</p>
    </>}
  </section>
}
