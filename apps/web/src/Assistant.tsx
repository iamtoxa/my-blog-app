import { useEffect, useMemo, useRef, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery } from '@tanstack/react-query'
import { ChartNoAxesCombined, CheckCheck, ChevronRight, CircleHelp, ClipboardList, FlaskConical, Lightbulb,
  List, Mail, MailOpen, MessagesSquare, RefreshCw, Search, TriangleAlert, Trophy, X } from 'lucide-react'
import { assistantCategories, assistantStatuses, type AssistantDetail, type AssistantCategory, type AssistantEvent,
type AssistantStatus } from '@blog/shared'
import { client } from './api'
import { changeRead, detail, emptyFilters, facts, feedOptions, groupEvents, refreshAssistant, statusNames, type Filters, type ReadChange } from './AssistantFeed'
import { AssistantLinks } from './AssistantLinks'
import { Inbox, OriginalRequest } from './Inbox'
import type { InboxDraft, DraftState } from './InboxComposer'
import { Notifications } from './Notifications'
import { v2 } from './v2'
import app from './App.module.scss'
import sheet from './Editor.module.scss'
import s from './Assistant.module.scss'

type Props = { eventId: string | null; openEvent: (id: string | null) => void; timezone: string }

const categories = {
  sync: ['Синхронизация', RefreshCw], idea: ['Идея', Lightbulb], analysis: ['Анализ', ChartNoAxesCombined],
  experiment: ['Эксперимент', FlaskConical], milestone: ['Достижение', Trophy], question: ['Вопрос', CircleHelp],
  task: ['Задача', ClipboardList], warning: ['Предупреждение', TriangleAlert],
} as const
const actors = { producer: 'Продюсер', owner: 'Автор', system: 'Система' }
const readOptions = { mutationFn: changeRead, onSettled: refreshAssistant, networkMode: 'always' as const }
function poll(query: { state: { errorUpdateCount: number; status: string } }) {
  return query.state.status === 'error' ? Math.min(120000, 25000 * 2 ** query.state.errorUpdateCount) : 25000
}

function FiltersBar({ filters, update, count }: { filters: Filters; update: (next: Filters) => void; count?: number }) {
  return <div className={s.filters}>
    <label className={s.search}><Search aria-hidden/><input type="search" aria-label="Поиск по заголовку и описанию"
      placeholder="Поиск по событиям" maxLength={200} value={filters.search} onChange={e => update({ ...filters, search: e.target.value })}/></label>
    <select aria-label="Категория" value={filters.category} onChange={e => update({ ...filters, category: e.target.value as AssistantCategory | '' })}>
      <option value="">Все категории</option>{assistantCategories.map(key => <option key={key} value={key}>{categories[key][0]}</option>)}
    </select>
    <select aria-label="Статус" value={filters.status} onChange={e => update({ ...filters, status: e.target.value as AssistantStatus | '' })}>
      <option value="">Все статусы</option>{assistantStatuses.map(key => <option key={key} value={key}>{statusNames[key]}</option>)}
    </select>
    <button className={s.unread} aria-pressed={filters.unread} onClick={() => update({ ...filters, unread: !filters.unread })}>
      <Mail aria-hidden/>Непрочитанные{count !== undefined && <span>{count}</span>}
    </button>
  </div>
}

function Meta({ event }: { event: AssistantEvent }) {
  return <span className={s.meta}>
    <span>{categories[event.category][0]}</span><span className={s.status} data-status={event.status}>{statusNames[event.status]}</span>
    {event.severity === 'urgent' && <strong>Срочно</strong>}
    {event.severity === 'attention' && <strong>Важно</strong>}
  </span>
}

function ReadButton({ event, busy, toggle, full }: { event: AssistantEvent; busy: boolean; toggle: (change: ReadChange) => void; full?: boolean }) {
  const label = event.readAt ? 'Отметить непрочитанным' : 'Отметить прочитанным'
  return <button className={full ? s.action : app.icon} title={label} aria-label={label} disabled={busy}
      onClick={() => toggle({ id: event.id, read: !event.readAt })}>
    {event.readAt ? <Mail aria-hidden/> : <MailOpen aria-hidden/>}{full && label}
  </button>
}

function Summary({ event }: { event: AssistantEvent }) {
  const items = facts(event.summary)
  if (!items.length) return null
  return <dl className={s.facts}>{items.map(({ name, value }) => <div key={name}><dt>{name}</dt><dd>{value.toLocaleString('ru')}</dd></div>)}</dl>
}

function EventDetail({ eventId, timezone, openEvent, openRequest }: Props & { eventId: string; openRequest: (id: string) => void }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const opened = useRef(false)
  const query = useQuery({ queryKey: ['v2', detail, { id: eventId }], queryFn: () => v2<AssistantDetail>(detail, { id: eventId }), refetchInterval: poll })
  const { mutate, isPending, isError } = useMutation(readOptions)
  const event = query.data?.event
  const requestId = event?.related.find(link => link.kind === 'assistant_request')?.id
  const close = () => openEvent(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  useEffect(() => {
    // Only the first fresh response counts as an open. Polling must respect a manual unread.
    if (opened.current || !event || !query.isFetchedAfterMount || !query.isSuccess) return
    opened.current = true
    if (!event.readAt) mutate({ id: event.id, read: true })
  }, [event, mutate, query.isFetchedAfterMount, query.isSuccess])
  const stamp = (value: string) => new Date(value).toLocaleString('ru', { timeZone: timezone, dateStyle: 'long', timeStyle: 'short' })
  return <dialog ref={dialog} className={sheet.sheet} aria-labelledby="assistant-title" onCancel={e => { e.preventDefault(); close() }}
    onClick={e => { if (e.target === e.currentTarget) close() }}>
    <header className={sheet.header}><h2 id="assistant-title">Событие</h2><button className={app.icon} aria-label="Закрыть событие" onClick={close}><X/></button></header>
    <div className={sheet.scroll}><div className={s.detail}>
      {query.isPending && <p role="status">{query.isPaused ? 'Событие недоступно без сети.' : 'Загрузка события…'}</p>}
      {query.isError && <p role="alert">{event ? 'Не удалось обновить событие.' : 'Событие недоступно.'} <button className={app.textButton} onClick={() => query.refetch()}>Повторить</button></p>}
      {event && query.data && <>
        <Meta event={event}/>
        <h3>{event.title}</h3>
        <div className={s.byline}>{actors[event.actorKind]} · <time dateTime={event.occurredAt}>{stamp(event.occurredAt)}</time> · {timezone}</div>
        {requestId && <OriginalRequest id={requestId} timezone={timezone}/>}
        <p className={s.body}>{event.body}</p>
        {(event.status === 'started' || event.status === 'progress') && <p className={s.muted}>В этой записи нет подтверждения завершения.</p>}
        <Summary event={event}/>
        <AssistantLinks links={query.data.related} artifacts={query.data.artifacts} openEvent={openEvent} openRequest={openRequest}/>
        {event.createdAt !== event.occurredAt && <p className={s.muted}>Записано: {stamp(event.createdAt)}</p>}
        {isError && <p role="alert">Не удалось подтвердить отметку о прочтении. Проверьте статус и повторите.</p>}
        <ReadButton full event={event} busy={isPending || !query.isFetchedAfterMount} toggle={mutate}/>
      </>}
    </div></div>
  </dialog>
}

export function Assistant({ eventId, openEvent, timezone, draft }: Props & { draft?: DraftState }) {
  const localDraft = useState<InboxDraft>({ body: '' })
  const [dialog, setDialog] = useState<{ id?: string } | null>(null)
  function openRequest(id: string) {
    if (eventId) openEvent(null)
    setDialog({ id })
  }
  useEffect(() => {
    const feed = () => setDialog(null)
    if (eventId) feed()
    window.addEventListener('pero-assistant', feed)
    return () => window.removeEventListener('pero-assistant', feed)
  }, [eventId])
  const [filters, setFilters] = useState(emptyFilters)
  const [search, setSearch] = useState('')
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(filters.search.trim()), 250)
    return () => window.clearTimeout(timer)
  }, [filters.search])
  const applied = { ...filters, search: filters.search.trim() ? search : '' }
  const filtered = Object.values(applied).some(Boolean)
  // The header's badge query is disabled throughout Assistant, including Dialog.
  const query = useInfiniteQuery({ ...feedOptions(applied), refetchInterval: poll })
  const read = useMutation(readOptions)
  const first = query.data?.pages[0]
  useEffect(() => {
    if (first && query.isFetchedAfterMount && query.isSuccess) {
      client.setQueryData(['v2', 'list_assistant_events', 'badge'], { unreadCount: first.unreadCount })
    }
  }, [first, query.isFetchedAfterMount, query.isSuccess, query.dataUpdatedAt])
  const groups = useMemo(() => groupEvents(query.data?.pages ?? [], timezone), [query.data, query.dataUpdatedAt, timezone])
  return <section className={s.screen}>
    <header className={s.heading}><h1>Ассистент</h1><span>{timezone === 'Europe/Moscow' ? 'МСК' : timezone}</span>
      {!dialog && <button className={s.action} disabled={!first?.unreadCount || read.isPending} onClick={() => first && read.mutate({ cutoff: first.cutoff })}>
        <CheckCheck aria-hidden/>Отметить все прочитанными
      </button>}
    </header>
    <div className={s.views} role="group" aria-label="Раздел ассистента">
      <button aria-pressed={!dialog} onClick={() => setDialog(null)}><List aria-hidden/>Лента</button>
      <button aria-pressed={!!dialog} onClick={() => setDialog({})}><MessagesSquare aria-hidden/>Диалог</button>
    </div>
    {dialog ? <Inbox id={dialog.id} timezone={timezone} openEvent={openEvent} openRequest={openRequest}
      showAll={() => setDialog({})} draft={draft ?? localDraft}/> : <>
    <Notifications/>
    <FiltersBar filters={filters} update={setFilters} count={first?.unreadCount}/>
    {read.isError && <p role="alert">Не удалось подтвердить отметку о прочтении. Проверьте статус и повторите.</p>}
    {query.isPending && <p className={s.notice} role="status">{query.isPaused ? 'Нет связи с сервером' : 'Загрузка событий…'}</p>}
    {query.isError && <div role="alert" className={s.notice}>
      {query.isFetchNextPageError ? 'Не удалось загрузить ещё события.' : 'Не удалось обновить ленту.'}
      {!query.isFetchNextPageError && <button className={app.button} onClick={() => query.refetch()}>Повторить</button>}
    </div>}
    {query.isSuccess && !groups.length && <div className={s.notice}>
      <img src="/art/notebook.svg" alt=""/>
      <h2>{filtered ? 'Нет событий по этим фильтрам' : 'Событий пока нет'}</h2>
      {filtered ? <button className={app.button} onClick={() => setFilters(emptyFilters)}>Сбросить фильтры</button>
        : <p>Здесь появятся итоги работы, идеи и вопросы продюсера.</p>}
    </div>}
    {groups.map(({ key, label, rows }) => <section key={key} className={s.group}>
      <h2><time dateTime={key}>{label}</time></h2>
      {rows.map(({ event, time, unconfirmed }) => {
        const Icon = categories[event.category][1]
        return <article className={s.entry} key={event.id} data-unread={!event.readAt}>
          <div className={s.rail}><time dateTime={event.occurredAt}>{time}</time><span data-kind={event.category}><Icon aria-hidden/></span></div>
          <div className={s.card}>
            <div className={s.top}><Meta event={event}/>
              <ReadButton event={event} busy={read.isPending} toggle={read.mutate}/>
            </div>
            <button className={s.open} onClick={() => openEvent(event.id)} aria-haspopup="dialog">
              <strong>{!event.readAt && <span className={s.dot} role="img" aria-label="Не прочитано"/>}{event.title}</strong>
              <span className={s.preview}>{event.body}</span><ChevronRight aria-hidden/>
            </button>
            {unconfirmed && <p className={s.muted}>В показанных событиях нет подтверждения завершения.</p>}
            {Object.keys(event.summary).length > 0 && <details><summary>Показатели</summary><Summary event={event}/></details>}
            <AssistantLinks links={event.related} openEvent={openEvent} openRequest={openRequest}/>
          </div>
        </article>
      })}
    </section>)}
    {query.hasNextPage && <button className={`${app.button} ${s.more}`} disabled={query.isFetching} onClick={() => query.fetchNextPage()}>
      {query.isFetchingNextPage ? 'Загрузка…' : query.isFetchNextPageError ? 'Повторить' : 'Показать ещё'}
    </button>}
    </>}
    {eventId && <EventDetail key={eventId} eventId={eventId} timezone={timezone} openEvent={openEvent} openRequest={openRequest}/>}
  </section>
}
