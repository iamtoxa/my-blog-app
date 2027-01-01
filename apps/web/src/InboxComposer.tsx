import type { Dispatch, RefObject, SetStateAction } from 'react'
import { useMutation } from '@tanstack/react-query'
import { Send, X } from 'lucide-react'
import type { InboxRequest } from '@blog/shared'
import { applyRequest, refreshInbox, submitMessage, type Submission } from './InboxApi'
import app from './App.module.scss'
import s from './Inbox.module.scss'

type Context = Pick<InboxRequest, 'id' | 'sequence' | 'body' | 'related'> & { kind: 'reply' | 'retry' }
export type InboxDraft = {
  body: string; context?: Context; verified?: boolean; attempt?: Submission; error?: string; sent?: boolean
}
export type DraftState = [InboxDraft, Dispatch<SetStateAction<InboxDraft>>]

export function submission({ attempt, context, body }: InboxDraft): Submission {
  if (attempt) return attempt
  const input = { clientRequestId: crypto.randomUUID(), body }
  if (!context) return input
  if (context.kind === 'reply') return { ...input, replyToRequestId: context.id }
  return { ...input, retryOfRequestId: context.id, ...(context.related.length && { related: context.related }) }
}

function sendError(error: Error) {
  if (navigator.onLine === false) return 'Нет сети. Когда связь вернётся, повторите отправку вручную.'
  const code = 'code' in error && error.code
  if (code === 'RATE_LIMITED' || code === 'RATE_LIMIT') return 'Слишком много запросов. Повторите отправку позже.'
  if (code === 'CONFLICT') return 'Сервер не подтвердил это сообщение. Сверьте его с историей перед повтором.'
  return 'Отправка не подтверждена. Повтор с тем же номером не создаст копию.'
}

type Props = { draft: DraftState; input: RefObject<HTMLTextAreaElement | null>; onSent: () => void }
export function InboxComposer({ draft: [draft, setDraft], input, onSent }: Props) {
  const { body, context, error, attempt } = draft
  const retry = context?.kind === 'retry'
  const sending = !!attempt && !error
  const invalid = !body.trim() || body.includes('\0') || body.length > 10000 || (retry && !draft.verified)
  const send = useMutation({
    networkMode: 'always', retry: false,
    mutationFn: (payload: Submission) => {
      if (navigator.onLine === false) throw new Error('offline')
      return submitMessage(payload)
    },
    onSuccess: async result => {
      await applyRequest(result)
      setDraft({ body: '', sent: true })
    },
    onError: reason => setDraft(current => ({ ...current, error: sendError(reason) })),
    onSettled: () => { void refreshInbox() },
  })
  function submit() {
    if (invalid || sending || send.isPending) return
    const payload = submission(draft)
    setDraft({ ...draft, attempt: payload, error: undefined })
    send.mutate(payload, { onSuccess: onSent })
  }
  return <form className={s.composer} aria-label="Новое сообщение" onSubmit={e => { e.preventDefault(); submit() }}>
    {context && <div className={s.context}>
      <span><b>{retry ? 'Повтор' : 'Ответ'} на сообщение №{context.sequence}</b><span>{context.body}</span></span>
      {!attempt && <button className={app.icon} type="button" aria-label="Убрать связь" onClick={() => {
        setDraft({ body: retry ? '' : body }); input.current?.focus()
      }}><X/></button>}
    </div>}
    {retry && <label className={s.verify}><input type="checkbox" checked={!!draft.verified} disabled={!!attempt}
      onChange={e => setDraft({ ...draft, verified: e.target.checked })}/>Я проверил, что действие не выполнено. Отправить как новый запрос.</label>}
    <textarea aria-label="Сообщение ассистенту" ref={input} rows={2} placeholder="Напишите продюсеру…" maxLength={10000}
      autoComplete="off" value={body} readOnly={!!attempt || retry} onChange={e => setDraft({ body: e.target.value, context })}
      onKeyDown={e => {
        if (e.key !== 'Enter' || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229 ||
          !matchMedia('(min-width: 768px) and (pointer: fine)').matches) return
        e.preventDefault()
        if (!attempt && !e.repeat) submit()
      }}/>
    {body.includes('\0') && <p role="alert">Удалите нулевой символ из сообщения.</p>}
    {error && <div className={s.failure}><p role="alert">{error}</p>
      <button type="button" onClick={() => {
        if (window.confirm('Сообщение могло сохраниться. Проверьте историю. Следующая отправка создаст новый запрос. Продолжить?')) {
          setDraft({ body, context: retry ? undefined : context }); input.current?.focus()
        }
      }}>Изменить как новое</button>
    </div>}
    <div className={s.send}>
      <span role="status">{sending ? 'Отправляется…' : draft.sent ? 'Отправлено' : `${body.length} / 10 000`}</span>
      <small>Shift + Enter — новая строка</small>
      <button className={app.primary} disabled={sending || invalid} type="submit"><Send aria-hidden/>
        {error ? 'Повторить отправку' : 'Отправить'}
      </button>
    </div>
  </form>
}
