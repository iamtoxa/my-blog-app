import { useEffect, useState } from 'react'
import { ArrowLeft, Layers, List, RefreshCw, Undo2, X } from 'lucide-react'
import { type Topic } from '@blog/shared'
import { useUI, type Page } from './model'
import { useV2 } from './v2'
import { ReviewCard } from './ReviewCard'
import { useReviewSession } from './ReviewSession'
import s from './Review.module.scss'

const reviewUrl = '/?ideas=review'
function atReview() { return new URLSearchParams(location.search).get('ideas') === 'review' }
export function useReviewNavigation(page: Page, set: (patch: { page: Page }) => void) {
  useEffect(() => {
    if (atReview()) set({ page: 'review' })
    function restore() {
      if (atReview()) set({ page: 'review' })
      else if (useUI.getState().page === 'review' || history.state?.ideas) set({ page: 'ideas' })
    }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [set])
  useEffect(() => {
    if (page !== 'review' && useUI.getState().page !== 'review' && atReview()) history.replaceState(null, '', '/')
  }, [page])
}
function allIdeas() {
  if (history.state?.fromBank) history.back()
  else {
    history.replaceState(null, '', '/')
    useUI.getState().navigate('ideas')
  }
}
export function IdeaTabs({ reviewing }: { reviewing: boolean }) {
  function open() {
    if (reviewing) return
    history.replaceState({ ideas: true }, '', '/')
    history.pushState({ fromBank: true }, '', reviewUrl)
    useUI.getState().navigate('review')
    window.scrollTo(0, 0)
  }
  return <div className={s.tabs} aria-label="Режим банка идей" role="group">
    <button aria-pressed={!reviewing} onClick={reviewing ? allIdeas : undefined}>{reviewing ? <ArrowLeft/> : <List/>}Все идеи</button>
    <button aria-pressed={reviewing} onClick={open}><Layers/>Разбор</button>
  </div>
}

export function Review({ active, timezone }: { active: boolean; timezone: string }) {
  const { mode, changeMode, query, item, next, draft, apply, undo, refresh, last, problem, notice, counts, offline,
    onDraft, blocked, changed, retry, pending, leaving } = useReviewSession(active)
  const topics = useV2<{ topics: Topic[] }>('list_topics', { includeArchived: true }, active)
  const [hint, showHint] = useState(true)
  if (!active) return null
  const total = Object.values(counts).reduce((a, b) => a + b, 0)
  const remaining = query.data?.remainingCount
  const conflict = problem?.attempt.decision.item ?? item
  const locked = pending || !!problem?.uncertain
  return <section className={s.review} aria-label="Разбор идей">
    <header className={s.heading}><h1>Банк идей</h1><IdeaTabs reviewing/></header>
    <div className={s.progress}>
      <select aria-label="Очередь разбора" value={mode} disabled={locked} onChange={e => changeMode(e.target.value === 'deferred' ? 'deferred' : 'new')}>
        <option value="new">Новые</option><option value="deferred">Отложенные</option>
      </select>
      <span>{total} разобрано · {remaining ?? '…'} осталось</span>
      <button onClick={() => refresh()} aria-label="Обновить" title="Обновить" disabled={locked || query.isFetching || offline}><RefreshCw/></button>
    </div>
    {hint && item && <aside className={s.hint}>
      <p>Потяните за «Свайп» или нажмите стрелку:<br/>← отклонить · → одобрить · ↓ отложить · ↑ начать сценарий</p>
      <button onClick={() => showHint(false)} aria-label="Скрыть подсказку"><X/></button>
    </aside>}
    {offline && <p className={s.error} role="status">Нет сети. Черновик останется здесь. После подключения отправьте решение вручную.</p>}
    {!offline && query.isError && <p role="alert" className={s.error}>Очередь не обновилась. <button onClick={() => refresh()} disabled={locked}>Повторить</button></p>}
    {query.isPending && !offline && <p role="status">Загрузка идей…</p>}
    {(problem || changed) && !pending && <div className={s.error} role="alert">
      <p>{problem?.message ?? 'Состав очереди изменился. Обновите карточку, чтобы продолжить.'}</p>
      {problem?.uncertain ? <button disabled={offline} onClick={retry}>Повторить отправку</button> : <>
        <button disabled={offline || query.isFetching} onClick={() => refresh()}>Обновить карточку</button>
        {problem?.attempt.kind !== 'undo' && <button disabled={offline || query.isFetching} onClick={() => refresh(true)}>Пропустить</button>}
        <button onClick={() => useUI.getState().set({ editor: { item: conflict, date: conflict.date } })}>Открыть детали</button>
      </>}
    </div>}
    {item ? <ReviewCard item={item} next={next} topics={topics.data?.topics ?? []} timezone={timezone}
      draft={draft} onDraft={onDraft} onAction={apply} disabled={blocked} offline={offline} leaving={leaving}/> :
      query.isSuccess && !query.isFetching && <div className={s.empty}>
        <img src="/art/plant.svg" alt=""/><h2>Всё разобрано</h2>
        <p>Одобрено: {counts.approve} · В работе: {counts.work}<br/>Отложено: {counts.defer} · Отклонено: {counts.reject}</p>
        {mode === 'new' && query.data.deferredCount > 0 && <button disabled={locked} onClick={() => changeMode('deferred')}>Разобрать отложенные</button>}
        <button disabled={locked} onClick={allIdeas}>Вернуться во «Все идеи»</button>
      </div>}
    <footer className={s.result}>
      <span role="status" aria-live="polite">{pending ? (leaving ? 'Сохраняем…' : 'Отменяем…') : notice}</span>
      <button disabled={!last || blocked || offline} onClick={undo}><Undo2/>Отменить последнее</button>
    </footer>
  </section>
}
