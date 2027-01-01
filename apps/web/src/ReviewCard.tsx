import { useCallback, useEffect, useId, useRef, useState, type CSSProperties, type PointerEvent } from 'react'
import { Check, ChevronDown, Clock3, Move, Rocket, X } from 'lucide-react'
import { reviewCommentLimit as commentLimit, type CardSummary, type Topic, type ReviewAction } from '@blog/shared'
import { Platform } from './Icons'
import { formatName, priorityName } from './labels'
import { channelName } from './model'
import { ReviewDetails } from './ReviewDetails'
import { reviewGesture, reviewKey, reviewThreshold, type ReviewStart } from './ReviewGesture'
import s from './ReviewCard.module.scss'

type Draft = { rating?: number | null; comment: string }
type Props = {
  item: CardSummary; next?: CardSummary; topics: Topic[]; timezone: string
  draft: Draft; onDraft: (draft: Draft) => void; onAction: (action: ReviewAction) => void
  disabled: boolean; offline: boolean; leaving?: ReviewAction
}

const actions = {
  reject: { label: 'Отклонить', icon: X }, approve: { label: 'Одобрить', icon: Check },
  defer: { label: 'Отложить', icon: Clock3 }, work: { label: 'Берём в работу', icon: Rocket },
}
const origins = { manual: 'Автор', producer: 'Dot', import: 'Импорт', legacy: 'Старая запись' }


function hasSelection() {
  return window.getSelection()?.isCollapsed === false
}

function useSwipe(locked: boolean, onAction: Props['onAction']) {
  const card = useRef<HTMLElement>(null)
  const start = useRef<(ReviewStart & { grip: HTMLElement }) | null>(null)
  const [motion, setMotion] = useState<ReturnType<typeof reviewGesture>>(null)
  const cancel = useCallback(() => {
    if (!start.current) return
    const { grip, pointerId } = start.current
    start.current = null
    if (grip.hasPointerCapture(pointerId)) grip.releasePointerCapture(pointerId)
    setMotion(null)
  }, [])

  useEffect(() => {
    if (locked) return
    const controller = new AbortController()
    const { signal } = controller
    // A second finger can land anywhere, including outside the captured grip.
    window.addEventListener('pointerdown', cancel, { capture: true, signal })
    window.addEventListener('blur', cancel, { signal })
    window.addEventListener('resize', cancel, { signal })
    window.addEventListener('orientationchange', cancel, { signal })
    window.visualViewport?.addEventListener('resize', cancel, { signal })
    document.addEventListener('visibilitychange', cancel, { signal })
    document.addEventListener('focusin', e => {
      if (e.target instanceof Element && e.target.closest('input, textarea, [contenteditable=true], dialog')) cancel()
    }, { signal })
    return () => { controller.abort(); cancel() }
  }, [locked, cancel])

  useEffect(() => {
    if (locked) return
    function keydown(event: KeyboardEvent) {
      const action = reviewKey(event)
      if (!action || event.defaultPrevented || start.current || hasSelection()) return
      if (event.target !== document.body && event.target !== card.current) return
      if (!card.current?.getClientRects().length || document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]')) return
      event.preventDefault()
      onAction(action)
    }
    window.addEventListener('keydown', keydown)
    return () => window.removeEventListener('keydown', keydown)
  }, [locked, onAction])

  function begin(e: PointerEvent<HTMLDivElement>) {
    if (locked || !e.isPrimary || e.button !== 0 || !card.current || hasSelection()) return
    if (document.activeElement?.closest('textarea, input:not([type=range]), [contenteditable=true]')) return
    const { pointerId, clientX, clientY, currentTarget: grip } = e
    grip.setPointerCapture(pointerId)
    start.current = { grip, pointerId, clientX, clientY, threshold: reviewThreshold(card.current.offsetWidth, card.current.offsetHeight) }
  }
  function move(e: PointerEvent<HTMLDivElement>) {
    if (!locked && start.current?.pointerId === e.pointerId) setMotion(reviewGesture(start.current, e))
  }
  function end(e: PointerEvent<HTMLDivElement>) {
    if (start.current?.pointerId !== e.pointerId) return
    const action = reviewGesture(start.current, e)?.action
    cancel()
    if (!locked && action && !hasSelection()) onAction(action)
  }
  return { card, motion, grip: { onPointerDown: begin, onPointerMove: move, onPointerUp: end, onPointerCancel: cancel, onLostPointerCapture: cancel } }
}

function Byline({ item }: { item: CardSummary }) {
  return <div className={s.byline}>
    <span aria-hidden="true"><Platform channel={item.channel}/></span>
    {[channelName[item.channel], item.format && formatName[item.format], origins[item.origin]].filter(Boolean).join(' · ')}
  </div>
}

function Summary({ item, topics }: Pick<Props, 'item' | 'topics'>) {
  const topic = topics.find(t => t.id === item.topicId)
  return <div className={s.summary}>
    <div className={s.facts}>
      {topic && <span>{topic.name}</span>}
      <span data-priority={item.priority}>Приоритет: {priorityName[item.priority ?? 'normal']}</span>
      {item.estimatedDurationSec != null && <span>{item.estimatedDurationSec} сек.</span>}
      {item.effortMinutes != null && <span>Работа: {item.effortMinutes} мин.</span>}
    </div>
    {item.hook?.trim() && <section><h3>Хук</h3><p>{item.hook}</p></section>}
    {item.premise?.trim() && <section><h3>Замысел</h3><p>{item.premise}</p></section>}
  </div>
}

function Rating({ rating, onChange, disabled }: { rating: number | null; onChange: (value: number | null) => void; disabled: boolean }) {
  const text = rating == null ? 'Без оценки' : `${rating} / 10`
  return <div className={s.rating}>
    <div><strong>Моя оценка</strong><span>{text}</span>
      <button type="button" disabled={disabled || rating == null} onClick={() => onChange(null)}>Убрать оценку</button>
    </div>
    <input type="range" aria-label="Моя оценка" aria-valuetext={text} min={0} max={10} step={1} value={rating ?? 0}
      disabled={disabled} data-unrated={rating == null} style={{ '--score': `${(rating ?? 0) * 10}%` } as CSSProperties}
      onChange={e => onChange(e.currentTarget.valueAsNumber)}
      // A native range has no empty state: explicitly selecting its initial zero fires no change.
      onClick={e => { if (rating == null && e.currentTarget.valueAsNumber === 0) onChange(0) }}
      onKeyDown={e => { if (rating == null && ['Home', 'ArrowLeft', 'ArrowDown'].includes(e.key)) onChange(0) }}/>
    <div><span>Не моё</span><span>Отлично</span></div>
  </div>
}

export function ReviewCard(props: Props) {
  return <ActiveCard key={props.item.id} {...props}/>
}

function ActiveCard({ item, next, topics, timezone, draft, onDraft, onAction, disabled, offline, leaving }: Props) {
  const [expanded, setExpanded] = useState(false)
  const title = useId(), body = useId()
  const locked = disabled || !!leaving
  const { card, motion, grip } = useSwipe(locked || offline, onAction)
  const direction = motion?.direction
  const indicator = direction && actions[direction]
  const rating = draft.rating === undefined ? item.authorRating ?? null : draft.rating
  const turn = motion && (direction === 'reject' || direction === 'approve') ? Math.max(-6, Math.min(6, motion.x / 25)) : 0
  const style = motion && !locked ? {
    transform: `translate3d(${motion.x}px, ${motion.y}px, 0) rotate(${turn}deg)`, '--progress': motion.progress,
  } as CSSProperties : undefined

  return <div className={s.stack} data-leaving={leaving}>
    {next && <div className={s.next} aria-hidden="true" inert>
      <Byline item={next}/><strong>{next.title}</strong>
      <Summary item={next} topics={topics}/>
    </div>}
    <div className={s.status} role="status" aria-live="polite">{leaving && <span>{actions[leaving].label} · Сохраняем…</span>}</div>
    <article ref={card} className={s.card} data-review-id={item.id} aria-labelledby={title} tabIndex={0} inert={locked}
      data-direction={direction} data-dragging={!!style} data-offline={offline} style={style}>
      <header className={s.heading}>
        <Byline item={item}/>
        <button type="button" onClick={() => setExpanded(!expanded)} aria-expanded={expanded} aria-controls={body} disabled={locked}>
          {expanded ? 'Свернуть' : 'Подробнее'}<ChevronDown/>
        </button>
      </header>
      <h2 id={title}>{item.title}</h2>
      <div id={body} key={expanded ? 'details' : 'summary'} className={s.scroll} tabIndex={0} role="region"
        aria-label={expanded ? 'Подробности идеи' : 'Содержание идеи'} data-review-details={expanded || undefined}>
        {expanded ? <ReviewDetails id={item.id} timezone={timezone}/> : <Summary item={item} topics={topics}/>}
      </div>
      <div {...grip} className={s.grip} data-review-grip="" aria-hidden="true"><Move/>Свайп</div>
      <div className={s.feedback}>
        <Rating rating={rating} onChange={value => onDraft({ ...draft, rating: value })} disabled={locked}/>
        <textarea rows={2} maxLength={commentLimit} aria-label="Комментарий к идее" placeholder="Что нравится, чего не хватает, почему не подходит?"
          value={draft.comment} disabled={locked} onChange={e => onDraft({ ...draft, comment: e.target.value })}/>
        {draft.comment.length >= commentLimit - 500 && <span className={s.counter}>{draft.comment.length} / {commentLimit}</span>}
      </div>
      <div className={s.actions}>
        {(Object.keys(actions) as ReviewAction[]).map(action => {
          const { label, icon: Icon } = actions[action]
          return <button key={action} type="button" data-action={action} disabled={locked || offline} onClick={() => onAction(action)}>
            <Icon aria-hidden="true"/>{label}
          </button>
        })}
      </div>
      {indicator && <div className={s.indicator} data-review-indicator={direction} aria-hidden="true">
        <span><indicator.icon/>{indicator.label}</span>
      </div>}
    </article>
  </div>
}
