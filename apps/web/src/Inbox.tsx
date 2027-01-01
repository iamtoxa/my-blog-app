import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { ArrowLeft, RefreshCw } from 'lucide-react'
import type { RequestStatus } from '@blog/shared'
import { refreshEvents } from './AssistantFeed'
import { active, detailOptions, historyOptions, requestNames, stamp } from './InboxApi'
import { InboxComposer, type DraftState } from './InboxComposer'
import { InboxMessage } from './InboxMessage'
import app from './App.module.scss'
import feed from './Assistant.module.scss'
import s from './Inbox.module.scss'

export function OriginalRequest({ id, timezone }: { id: string; timezone: string }) {
  const query = useQuery(detailOptions(id))
  return <div className={s.original}>
    <b>Сообщение Антона</b>
    {query.isPending && <p role="status">{query.isPaused ? 'Нет связи с сервером.' : 'Загрузка сообщения…'}</p>}
    {query.isError && <p role="alert">Не удалось обновить сообщение. <button onClick={() => query.refetch()}>Повторить</button></p>}
    {query.data && <> · {stamp(query.data.createdAt, timezone)}<p className={s.text}>{query.data.body}</p></>}
  </div>
}

type Props = {
  id?: string; timezone: string; draft: DraftState; showAll: () => void
  openEvent: (id: string | null) => void; openRequest: (id: string) => void
}
export function Inbox({ id, timezone, draft, openEvent, openRequest, showAll }: Props) {
  const [status, filter] = useState<RequestStatus | ''>('')
  const [value, setDraft] = draft
  const input = useRef<HTMLTextAreaElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const history = useInfiniteQuery({ ...historyOptions(status), enabled: !id,
    refetchInterval: q => q.state.data?.pages[0]?.activeCount ? 3000 : false,
  })
  const detail = useQuery({ ...detailOptions(id ?? ''), enabled: !!id,
    refetchInterval: q => q.state.data && active(q.state.data.status) ? 3000 : false,
  })
  const query = id ? detail : history
  const activeCount = id ? Number(!!detail.data && active(detail.data.status)) : history.data?.pages[0]?.activeCount
  const lastActive = useRef(0)
  useEffect(() => {
    if (activeCount === undefined) return
    if (lastActive.current > activeCount) void refreshEvents()
    lastActive.current = activeCount
  }, [activeCount])
  // Keep the viewport on the same message when a previous page is prepended.
  const rows = id ? (detail.data ? [detail.data] : []) : (history.data?.pages.flatMap(page => page.requests) ?? []).reverse()
  const byId = new Map(rows.map(row => [row.id, row]))
  const older = !id && history.hasNextPage
  const previous = useRef({ key: '', first: '', height: 0 })
  useLayoutEffect(() => {
    const el = list.current!
    const key = id ?? `history:${status}`
    const first = rows[0]?.id ?? ''
    const before = previous.current
    if (key !== before.key || !before.first) {
      el.scrollTop = id ? 0 : el.scrollHeight
      follow.current = !id
    } else if (first && before.first !== first && byId.has(before.first)) {
      el.scrollTop += el.scrollHeight - before.height
    } else if (follow.current) el.scrollTop = el.scrollHeight
    previous.current = { key, first, height: el.scrollHeight }
  }, [id, status, query.data, query.dataUpdatedAt])
  useEffect(() => {
    if (id) list.current?.focus()
  }, [id])
  return <section className={s.dialog} aria-label="Диалог с продюсером">
    <div className={s.tools}>
      {id ? <button className={feed.action} onClick={() => { filter(''); showAll() }}><ArrowLeft aria-hidden/>Вся переписка</button> :
        <select aria-label="Статус запроса" value={status} onChange={e => filter(e.target.value as RequestStatus | '')}>
          <option value="">Все сообщения</option>
          {Object.entries(requestNames).map(([key, name]) => <option value={key} key={key}>{name}</option>)}
        </select>}
      {!!activeCount && !id && <span>Активных: {activeCount}</span>}
      <button className={app.icon} aria-label="Обновить диалог" disabled={query.isFetching} onClick={() => query.refetch()}><RefreshCw/></button>
    </div>
    {query.isPaused && <p role="status">Нет сети. История не обновляется.</p>}
    {query.isError && <div role="alert">{!id && history.isFetchNextPageError ? 'Не удалось загрузить предыдущие сообщения.' : 'Не удалось обновить диалог.'}
      <button onClick={() => !id && history.isFetchNextPageError ? history.fetchNextPage() : query.refetch()}>Повторить</button>
    </div>}
    <div className={s.history} tabIndex={0} role="region" aria-label="История сообщений" ref={list} onScroll={e => {
      const el = e.currentTarget
      follow.current = el.scrollHeight - el.scrollTop - el.clientHeight < 48
    }}>
      {query.isPending && !query.isPaused && <p className={feed.notice} role="status">Загрузка сообщений…</p>}
      {older && <button className={`${app.button} ${s.more}`} disabled={history.isFetching} onClick={() => history.fetchNextPage()}>
        {history.isFetchingNextPage ? 'Загрузка…' : 'Показать предыдущие'}
      </button>}
      {query.isSuccess && !rows.length && <div className={feed.notice}>
        <img src="/art/notebook.svg" alt=""/>
        <h2>{status ? 'Нет сообщений с этим статусом' : 'Что поручим продюсеру?'}</h2>
        {status ? <button className={app.button} onClick={() => filter('')}>Все сообщения</button> :
          <p>Попросите Dot разобрать публикацию или предложить идею. Ответ появится здесь и в ленте.</p>}
      </div>}
      {Array.from(byId.values(), row => <InboxMessage key={row.id} row={row} timezone={timezone}
        parent={byId.get(row.replyToRequestId ?? row.retryOfRequestId ?? '')} openEvent={openEvent} openRequest={openRequest}
        locked={!!value.attempt || value.context?.kind === 'retry'} hasDraft={!!value.body || !!value.context}
        compose={kind => {
          const { id, sequence, body, related } = row
          setDraft({ body: kind === 'retry' ? body : value.body, context: { kind, id, sequence, body, related } })
          input.current?.focus()
        }}/>)}
    </div>
    <InboxComposer draft={draft} input={input} onSent={() => {
      follow.current = true
      filter('')
      if (id) showAll()
      else if (list.current) list.current.scrollTop = list.current.scrollHeight
    }}/>
  </section>
}
