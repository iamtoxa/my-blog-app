import { useMutation } from '@tanstack/react-query'
import { Feather, Reply, RotateCcw } from 'lucide-react'
import type { InboxRequest } from '@blog/shared'
import { AssistantLinks } from './AssistantLinks'
import { active, ageMinutes, applyRequest, changeRequest, refreshInbox, requestNames, stamp } from './InboxApi'
import s from './Inbox.module.scss'

const explanations = {
  awaiting_input: 'Ответьте на вопрос, чтобы продюсер мог продолжить.',
  partial: 'Проверьте, что удалось сделать, прежде чем продолжать.',
  failed: 'Проверьте результат перед повтором.',
  needs_review: 'Время работы истекло без подтверждения результата. Проверьте, что уже сделано. Автоматического повтора не будет.',
  cancelled: 'Выполненные действия не откатываются.',
  completed: '', in_progress: '', queued: '',
}
function Timing({ row, timezone }: { row: InboxRequest; timezone: string }) {
  const { createdAt, signalAcceptedAt, claimedAt, finishedAt, response } = row
  const intervals = [
    ['Сохранение → приём сигнала', createdAt, signalAcceptedAt],
    ['Приём сигнала → начало работы', signalAcceptedAt, claimedAt],
    ['Время работы', claimedAt, finishedAt],
    ['Ответ → постановка push в очередь', finishedAt, row.pushQueuedAt],
  ].flatMap(([label, from, to]) => {
    if (!from || !to) return []
    const elapsed = Date.parse(to) - Date.parse(from)
    return elapsed >= 0 ? [{ label, seconds: elapsed / 1000 }] : []
  })
  if (!intervals.length && !response?.readAt) return null
  return <details className={s.timing}>
    <summary>Время обработки</summary>
    {intervals.map(({ label, seconds }) => <p key={label}>{label}: {seconds.toLocaleString('ru')} с</p>)}
    {response?.readAt && <p>Прочитано в ленте: {stamp(response.readAt, timezone)}</p>}
  </details>
}
function Progress({ row, timezone }: { row: InboxRequest; timezone: string }) {
  const { status, signalState, claimedAt, finishedAt, cancellationRequestedAt, signalAcceptedAt } = row
  const waiting = status === 'queued'
  const running = status === 'in_progress'
  const delayed = waiting && !claimedAt && Date.now() - Date.parse(row.createdAt) > 300000
  const failedSignal = signalState === 'retry' || signalState === 'dead'
  const mutation = useMutation({ networkMode: 'always', retry: false,
    mutationFn: (action: 'cancel' | 'resignal') => changeRequest(row, action),
    onSuccess: applyRequest, onSettled: () => { void refreshInbox() },
  })
  const time = (value: string) => <time dateTime={value}>{stamp(value, timezone)}</time>
  const canCancel = active(status) && !cancellationRequestedAt
  const canSignal = waiting && (failedSignal || (delayed && signalState === 'accepted'))
  return <div className={s.progress}>
    <div role="status">
      <b data-status={status}>{requestNames[status]}</b>
      {claimedAt && <span> · Dot взял в работу {time(claimedAt)}</span>}
      {finishedAt && <span> · Итог {time(finishedAt)}</span>}
      {waiting && <>
        {signalState === 'accepted' && <p>Сигнал передан{signalAcceptedAt && <> {time(signalAcceptedAt)}</>}. Dot ещё не взял запрос в работу.</p>}
        {(failedSignal || signalState === 'disabled') && <p>Запрос сохранён; ожидает резервной проверки.</p>}
        {(signalState === 'pending' || signalState === 'sending') && <p>Запрос сохранён. Передаём сигнал.</p>}
        {delayed && <p>Ожидание: {ageMinutes(row.createdAt)} мин. Начало работы пока не подтверждено. Это не ошибка выполнения.</p>}
      </>}
      {running && row.progressText && <p>{row.progressText}</p>}
      {running && cancellationRequestedAt && <p><strong>Запрошена отмена</strong> · {time(cancellationRequestedAt)}. Ждём подтверждения Dot.</p>}
      {running && <p>Отмена не откатит уже выполненные действия.</p>}
      {explanations[status] && <p>{explanations[status]}</p>}
    </div>
    {!active(status) && <Timing row={row} timezone={timezone}/>}
    {mutation.isError && active(status) && <p role="alert">{mutation.variables === 'resignal'
      ? 'Повтор сигнала не подтверждён. Проверьте статус и попробуйте через минуту.'
      : 'Отмена не подтверждена. Проверьте обновлённый статус.'}</p>}
    {(canSignal || canCancel) && <div className={s.actions}>
      {canSignal && <button disabled={mutation.isPending} onClick={() => mutation.mutate('resignal')}>Повторить сигнал</button>}
      {canCancel && <button disabled={mutation.isPending} onClick={() => mutation.mutate('cancel')}>{running ? 'Запросить отмену' : 'Отменить'}</button>}
    </div>}
  </div>
}

type Props = {
  row: InboxRequest; parent?: InboxRequest; timezone: string; locked: boolean; hasDraft: boolean
  openEvent: (id: string | null) => void; openRequest: (id: string) => void; compose: (kind: 'reply' | 'retry') => void
}
export function InboxMessage({ row, parent, timezone, locked, hasDraft, openEvent, openRequest, compose }: Props) {
  const { id, response, status } = row
  const origin = row.replyToRequestId ?? row.retryOfRequestId
  const links = { openEvent, openRequest }
  return <article className={s.pair} aria-label={`Сообщение №${row.sequence}`} data-request-id={id}>
    <div className={s.owner}>
      <div className={s.byline}><b>Вы · №{row.sequence}</b><time dateTime={row.createdAt}>{stamp(row.createdAt, timezone)}</time></div>
      {origin && <button className={s.quote} onClick={() => openRequest(origin)}>
        {row.replyToRequestId ? 'Ответ' : 'Повтор'} на сообщение{parent ? ` №${parent.sequence} · ${parent.body}` : ' · Открыть оригинал'}
      </button>}
      <p className={s.text}>{row.body}</p>
      <AssistantLinks {...links} links={row.related}/>
      <Progress row={row} timezone={timezone}/>
    </div>
    {response && <div className={s.producer}>
      <div className={s.byline}><b><Feather aria-hidden/>Dot · Продюсер</b><time dateTime={response.occurredAt}>{stamp(response.occurredAt, timezone)}</time></div>
      <h3>{response.title}</h3>
      <p className={s.text}>{response.body}</p>
      <AssistantLinks {...links} links={response.related.filter(link => link.kind !== 'assistant_request' || link.id !== id)} artifacts={row.artifacts}/>
      <button className={s.event} onClick={() => openEvent(response.id)} aria-haspopup="dialog">Открыть в ленте</button>
    </div>}
    <div className={s.actions}>
      <button disabled={locked} onClick={() => compose('reply')}><Reply aria-hidden/>{status === 'awaiting_input' ? 'Уточнить' : 'Ответить'}</button>
      {(status === 'failed' || status === 'needs_review') && <button disabled={locked || hasDraft} onClick={() => compose('retry')}>
        <RotateCcw aria-hidden/>Повторить запрос</button>}
    </div>
  </article>
}
