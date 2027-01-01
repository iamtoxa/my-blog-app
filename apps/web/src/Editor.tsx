import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Archive, ArchiveRestore, CalendarDays, CalendarPlus, ChartNoAxesCombined, CircleCheck, FlaskConical, Lightbulb, NotebookPen, X } from 'lucide-react'
import { channels, statuses, type Card, type CardSummary, type ItemComment, type ItemEvent, type Settings, type Topic } from '@blog/shared'
import { channelName, clearFilters, statusName, today, useUI, type Editor as Entry } from './model'
import { useCommand, useV2, v2 } from './v2'
import { Platform } from './Icons'
import { ExperimentLinks } from './Experiments'
import { PublicationMetrics } from './Analytics'
import { cardInput, changedFields, draftOf, httpUrl, planWarnings, publicationInstants, rebaseDraft, weekOf, withDate, type Draft } from './EditorDraft'
import { Feedback, Metadata, References, Script, Section, Shots, stamp, Timeline } from './EditorSections'
import ui from './App.module.scss'
import s from './Editor.module.scss'

type Detail = { item: Card; comments: ItemComment[]; events: ItemEvent[] }
type Page = { items: CardSummary[]; nextCursor: string | null }
type Confirmation = { title: string; messages: string[]; action: string; run: () => void }

const fieldName: Record<keyof Draft, string> = {
  title: 'Заголовок', channel: 'Площадка', notes: 'Заметки', format: 'Формат', topicId: 'Направление',
  priority: 'Приоритет', tags: 'Метки', hook: 'Хук', premise: 'Замысел', script: 'Сценарий',
  estimatedDurationSec: 'Длительность', effortMinutes: 'Время работы', productionStage: 'Стадия',
  decision: 'Решение', decisionReason: 'Причина решения', authorRating: 'Оценка автора',
  shotPlan: 'План съёмки', references: 'Референсы', date: 'Дата', time: 'Время', status: 'Статус',
}

async function checkWeek(draft: Draft, id: string | undefined, settings: Settings) {
  const { dateFrom, dateTo } = weekOf(draft.date!)
  const items: CardSummary[] = []
  let cursor: string | null = null
  do {
    const page: Page = await v2<Page>('list_items_v2', {
      kind: 'publication', dateFrom, dateTo, archived: false, limit: 100, ...(cursor && { cursor }),
    })
    items.push(...page.items)
    cursor = page.nextCursor
  } while (cursor)
  return planWarnings(draft, id, settings, items)
}

function Sheet({ title, close, children }: { title: string; close: () => void; children: ReactNode }) {
  const dialog = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  return <dialog ref={dialog} className={s.sheet} aria-labelledby="dialog-title"
    onCancel={e => { e.preventDefault(); close() }} onClick={e => { if (e.target === e.currentTarget) close() }}>
    <header className={s.header}>
      <h2 id="dialog-title">{title}</h2>
      <button type="button" className={ui.icon} aria-label="Закрыть" onClick={close}><X/></button>
    </header>
    {children}
  </dialog>
}

export function Editor({ entry }: { entry: Entry }) {
  const set = useUI(state => state.set)
  const detail = useV2<Detail>('get_item_v2', { id: entry.item?.id }, !!entry.item)
  if (entry.item && !detail.data) return <Sheet title="Карточка" close={() => set({ editor: null })}>
    <div className={s.notice}>{detail.isError ? <>
      <p role="alert">{detail.error.message}</p><button className={ui.button} onClick={() => detail.refetch()}>Повторить</button>
    </> : <p role="status">Загрузка карточки…</p>}</div>
  </Sheet>
  return <CardEditor key={entry.item?.id ?? 'new'} entry={entry} detail={entry.item ? detail.data : undefined}
    reload={async () => (await detail.refetch({ throwOnError: true })).data!.item}/>
}

function CardEditor({ entry, detail, reload }: { entry: Entry; detail?: Detail; reload: () => Promise<Card> }) {
  const { set, selected } = useUI()
  const topics = useV2<{ topics: Topic[] }>('list_topics', { includeArchived: true })
  const settings = useV2<{ settings: Settings }>('get_blog_settings')
  const blog = settings.data?.settings
  const command = useCommand()
  const publication = useRef<HTMLDetailsElement>(null)
  const scroll = useRef<HTMLDivElement>(null)
  // Hold the original revision through background refetches and independent comment writes.
  const [item, setItem] = useState(detail?.item)
  const [base, setBase] = useState(() => draftOf(item))
  const [draft, setDraft] = useState(() => {
    if (!item) return withDate(base, entry.date)
    if (entry.item?.date !== entry.date && entry.item?.revision === item.revision) return withDate(base, entry.date)
    return base
  })
  const [comment, setComment] = useState('')
  const [createKey] = useState(() => crypto.randomUUID())
  const commentKey = useRef(crypto.randomUUID())
  const [fact, setFact] = useState<string | null>(null)
  const [occurrence, setOccurrence] = useState('')
  const [checking, setChecking] = useState(false)
  const [confirm, setConfirm] = useState<Confirmation | null>(null)
  const [error, setError] = useState('')
  const [conflict, setConflict] = useState(false)
  const [review, setReview] = useState<(keyof Draft)[] | null>(null)
  const busy = command.isPending || checking
  const idea = draft.date === null
  const published = item?.status === 'published'
  const recording = fact !== null && !item?.publishedAt
  const instants = fact && recording && blog ? publicationInstants(fact, blog.timezone) : []
  const publishedAt = instants.length === 1 ? instants[0] : instants.find(v => v === occurrence) ?? null
  const dirty = changedFields(base, draft).length > 0 || fact !== null || !!comment.trim()
  const heading = idea ? (item ? 'Идея' : 'Новая идея') : (item?.date ? 'Публикация' : 'Новая публикация')
  const saveLabel = recording ? 'Подтвердить публикацию' : item && !item.date && !idea ? 'Запланировать' : 'Сохранить'
  const update = (patch: Partial<Draft>) => { setDraft(prev => ({ ...prev, ...patch })); setError('') }
  const fields = { draft, update }
  const dismiss = () => set({ editor: null })
  function close() {
    if (busy) return
    if (confirm) return setConfirm(null)
    if (!dirty) return dismiss()
    setConfirm({ title: 'Закрыть без сохранения?', messages: ['Несохранённые изменения будут потеряны.'], action: 'Закрыть без сохранения', run: dismiss })
  }
  function fail(err: unknown) {
    const e = err as Error & { code?: string; currentRevision?: number }
    if (e.code === 'CONFLICT' && item && e.currentRevision) {
      setConflict(true)
      setError(`Конфликт версий. Карточка уже изменена${e.currentRevision ? ` (версия ${e.currentRevision})` : ''}. Ваши правки остались в редакторе.`)
    } else setError(e.message || 'Не удалось выполнить запрос. Попробуйте ещё раз.')
  }
  async function reread() {
    setChecking(true)
    try {
      const fresh = await reload()
      const next = draftOf(fresh)
      const merged = rebaseDraft(base, draft, next)
      const local = changedFields(next, merged)
      setReview(changedFields(base, next).filter(k => local.includes(k)))
      if (fresh.publishedAt) { setFact(null); setOccurrence('') }
      setItem(fresh)
      setBase(next)
      setDraft(merged)
      setConflict(false)
      setError('')
      scroll.current?.scrollTo(0, 0)
    } catch (err) { fail(err) } finally { setChecking(false) }
  }
  function append(kind: ItemComment['kind']) {
    if (!item || busy || !comment.trim()) return
    setError('')
    command.mutate({ name: 'append_item_comment', input: { itemId: item.id, kind, body: comment.trim(), idempotencyKey: commentKey.current } }, {
      onSuccess: () => { setComment(''); commentKey.current = crypto.randomUUID() }, onError: fail,
    })
  }
  async function itemAction(name: 'archive_item' | 'restore_item' | 'correct_publication', action: string) {
    if (!item || busy) return
    if (dirty) return setError('Сначала сохраните изменения карточки и отправьте комментарий, если он есть.')
    const correction = name === 'correct_publication'
    const messages = correction ? ['Факт публикации будет отменён. Карточка останется в календаре, история сохранится.']
      : [name === 'archive_item' ? 'Карточка исчезнет из активных списков. Её можно восстановить из архива.' : 'Карточка вернётся в активные списки.']
    if (name === 'restore_item' && item.date && !published) {
      if (!blog) return setError('Для проверки плана нужны настройки блога. Проверьте раздел «Публикация».')
      setChecking(true)
      try { messages.push(...await checkWeek(draft, item.id, blog)) }
      catch (err) { fail(err); return } finally { setChecking(false) }
    }
    const label = correction ? 'Подтвердить отмену' : name === 'archive_item' ? 'Архивировать' : 'Восстановить'
    setConfirm({ title: `${action}?`, messages, action: label, run: () => {
      command.mutate({ name, input: { id: item.id, expectedRevision: item.revision, ...(correction && { confirm: true }) } }, {
        onSuccess: dismiss, onError: fail,
      })
    } })
  }
  function save(changes: object) {
    const mutation = item ? { name: 'update_item_v2', input: { id: item.id, expectedRevision: item.revision, changes } }
      : { name: 'create_item_v2', input: { ...changes, idempotencyKey: createKey } }
    command.mutate(mutation, { onError: fail, onSuccess: () => {
      if (item && draft.date === item.date) return dismiss()
      set({ editor: null, ...clearFilters, selected: draft.date ?? selected, page: idea ? 'ideas' : 'calendar' })
    } })
  }
  async function submit() {
    if (busy || confirm || conflict || !draft.title.trim()) return
    setError('')
    if (comment.trim()) return setError('В разделе «Обратная связь» остался неотправленный комментарий. Отправьте его или очистите поле.')
    if (recording && !publishedAt) return setError('Проверьте фактическую дату и время публикации в часовом поясе блога.')
    try {
      const changes = cardInput(base, draft, !item, publishedAt)
      if (!Object.keys(changes).length) return dismiss()
      const planning = draft.date && !item?.archivedAt && (['date', 'time', 'channel'].some(k => k in changes) || changes.status === 'planned')
      const messages: string[] = []
      if (planning) {
        if (!blog) return setError('Для проверки плана нужны настройки блога. Проверьте раздел «Публикация».')
        setChecking(true)
        messages.push(...await checkWeek(draft, item?.id, blog))
      }
      const overlaps = review?.filter(key => key in changes)
      if (overlaps?.length) messages.push(`Ваши правки заменят изменения на сервере: ${overlaps.map(key => fieldName[key]).join(', ')}.`)
      if (messages.length) {
        setConfirm({ title: planning ? 'Проверить план' : 'Заменить изменения?', messages, action: 'Всё равно сохранить', run: () => save(changes) })
        return
      }
      save(changes)
    } catch (err) { fail(err) } finally { setChecking(false) }
  }
  function schedule() {
    const current = today()
    setDraft(withDate(draft, item?.date ?? (selected < current ? current : selected)))
    publication.current!.open = true
    requestAnimationFrame(() => publication.current?.scrollIntoView({ block: 'start' }))
  }
  return <Sheet title={item?.archivedAt ? `${heading} · архив` : heading} close={close}>
    <div ref={scroll} className={s.scroll} inert={!!confirm}>
      {review && <aside className={s.review} role="status">
        <strong>Загружена версия {item?.revision}.</strong> Ваши правки оставлены в полях. Проверьте их перед сохранением.
        {review.map(key => <details key={key}>
          <summary>Версия на сервере · {fieldName[key]}</summary>
          <pre>{typeof base[key] === 'string' ? base[key] : JSON.stringify(base[key], (k, v) => k === 'rowKey' ? undefined : v, 2)}</pre>
        </details>)}
        {published && <p>Публикация подтверждена на сервере. Использованы её дата, время и стадия.</p>}
      </aside>}
      <form className={s.fields} id="card-editor" onSubmit={e => { e.preventDefault(); void submit() }}
        onInvalid={e => { const section = (e.target as HTMLElement).closest('details'); if (section) section.open = true }}>
        <fieldset disabled={busy}>
          <Section title="Основное" icon={NotebookPen} open>
            <label>Заголовок<input autoFocus required maxLength={140} placeholder={idea ? 'О чём хочется рассказать?' : 'Тема публикации'} value={draft.title} onChange={e => update({ title: e.target.value })}/></label>
            <fieldset><legend>Площадка</legend><div className={`${ui.platforms} ${s.platforms}`}>
              {channels.map(channel => <button key={channel} type="button" disabled={!!item?.externalPlatform && channel !== item.externalPlatform} aria-label={channelName[channel]} aria-pressed={channel === draft.channel} onClick={() => update({ channel })}><Platform channel={channel}/>{channelName[channel]}</button>)}
            </div></fieldset>
            <button type="button" className={`${ui.textButton} ${s.jump}`} onClick={idea ? schedule : () => {
              publication.current!.open = true
              publication.current!.scrollIntoView({ block: 'start' })
            }}><CalendarPlus/>{idea ? 'Назначить дату публикации' : `В календаре · ${draft.date || 'Выбрать дату'}${draft.time ? `, ${draft.time}` : ''}`}</button>
            <Metadata {...fields} topics={topics.data?.topics ?? []} published={published || recording}/>
            {topics.isError && <p role="alert">{topics.error.message} <button type="button" onClick={() => topics.refetch()}>Повторить</button></p>}
          </Section>
          <Section title="Публикация" icon={CalendarDays} sectionRef={publication} open={!idea} hint={idea ? 'Без даты' : statusName[recording ? 'published' : draft.status]}>
            {idea ? <button className={ui.button} type="button" onClick={schedule}><CalendarPlus/>Выбрать дату</button> : <>
              <h3>План{blog && ` · ${blog.timezone}`}</h3>
              {settings.isPending && <p role="status">Загрузка настроек…</p>}
              {settings.isError && <p role="alert">{settings.error.message} <button type="button" onClick={() => settings.refetch()}>Повторить</button></p>}
              <div className={s.grid}>
                <label>Дата<input type="date" required min="0001-01-01" max="9999-12-31" value={draft.date ?? ''} onChange={e => update({ date: e.target.value })}/></label>
                <label>Время<input type="time" value={draft.time ?? ''} onChange={e => update({ time: e.target.value || null })}/></label>
              </div>
              {draft.date && blog?.restWeekdays.includes(weekOf(draft.date).weekday) && <p className={s.rest}>День отдыха по настройкам блога</p>}
              <label>Статус<select value={recording ? 'published' : draft.status} disabled={published || recording} onChange={e => update({ status: e.target.value as Draft['status'] })}>
                {statuses.filter(st => st !== 'published' || published || recording).map(st => <option key={st} value={st}>{statusName[st]}</option>)}
              </select></label>
              {published ? <p className={s.muted}>Опубликованную запись нельзя вернуть в банк идей. Сначала отмените факт публикации.</p>
                : <button type="button" className={`${ui.textButton} ${s.jump}`} disabled={recording} onClick={() => setDraft(withDate(draft, null))}><Lightbulb/>В банк идей</button>}
              <div className={s.fact}>
                <h3><CircleCheck/>Факт публикации</h3>
                {item?.publishedAt ? <time dateTime={item.publishedAt}>{stamp(item.publishedAt, blog?.timezone)} · {blog?.timezone ?? 'UTC'}</time> : <>
                  {published && <p>Опубликовано. Точное время неизвестно.</p>}
                  {recording ? <>
                    <label>Фактические дата и время · {blog?.timezone}<input type="datetime-local" required value={fact ?? ''} onChange={e => { setFact(e.target.value); setOccurrence('') }}/></label>
                    {fact && blog && !instants.length && <p role="alert">Такого времени в этом часовом поясе нет.</p>}
                    {instants.length > 1 && <label>Время повторяется. Уточните момент<select required value={occurrence} onChange={e => setOccurrence(e.target.value)}>
                      <option value="">Выберите время UTC</option>{instants.map(v => <option key={v}>{v}</option>)}
                    </select></label>}
                    <p className={s.muted}>Статус и стадия станут «Опубликовано». Плановое время не изменится.</p>
                    <button className={ui.button} type="button" onClick={() => { setFact(null); setOccurrence('') }}>Не указывать факт</button>
                  </> : <button type="button" disabled={!blog} className={ui.button} onClick={() => setFact('')}>{published ? 'Указать точное время' : 'Отметить опубликованной'}</button>}
                </>}
                {published && <button type="button" className={ui.button} onClick={() => itemAction('correct_publication', 'Отменить факт публикации')}>Отменить факт публикации</button>}
              </div>
            </>}
            {item?.caption && <label>Оригинальная подпись<textarea readOnly rows={4} value={item.caption}/></label>}
            {item?.permalink && httpUrl(item.permalink) && <a href={item.permalink} target="_blank" rel="noopener noreferrer">Открыть публикацию</a>}
            {item?.externalMediaId && <p className={s.muted}>{item.externalPlatform} · {item.externalAccountHandle} · {item.externalMediaId}</p>}
          </Section>
          <Script {...fields}/>
          <Shots {...fields}/>
          <References {...fields}/>
          <Feedback {...fields} comments={detail?.comments} timezone={blog?.timezone} body={comment} setBody={setComment} append={append}/>
        </fieldset>
      </form>
      <Section title="Эксперименты" icon={FlaskConical}>
        {item ? <ExperimentLinks itemId={item.id}/> : <p className={s.muted}>Связи доступны после сохранения.</p>}
      </Section>
      <Section title="Аналитика" icon={ChartNoAxesCombined}>
        {item && published ? <PublicationMetrics itemId={item.id}/> : <p className={s.muted}>Статистика доступна после публикации.</p>}
      </Section>
      <Timeline item={item} events={detail?.events ?? []} timezone={blog?.timezone}/>
      {item && <div className={s.archive}>{item.archivedAt
        ? <button className={ui.button} disabled={busy} onClick={() => itemAction('restore_item', 'Восстановить из архива')}><ArchiveRestore/>Восстановить из архива</button>
        : <button className={ui.button} disabled={busy} onClick={() => itemAction('archive_item', 'В архив')}><Archive/>В архив</button>}
      </div>}
    </div>
    <footer className={s.footer}>
      {confirm ? <>
        <div role="alert" className={s.confirm}><strong>{confirm.title}</strong>{confirm.messages.map(text => <p key={text}>{text}</p>)}</div>
        <div className={s.actions}>
          <button type="button" className={ui.button} autoFocus onClick={() => setConfirm(null)}>Отмена</button>
          <button key="confirm" type="button" className={ui.primary} onClick={() => { setConfirm(null); confirm.run() }}>{confirm.action}</button>
        </div>
      </> : <>
        {error && <p role="alert">{error}</p>}
        <div className={s.actions}>
          <button type="button" className={ui.button} disabled={busy} onClick={close}>Отмена</button>
          {conflict ? <button key="reload" type="button" className={ui.primary} disabled={busy} onClick={reread}>Перечитать карточку</button>
            : <button key="save" form="card-editor" type="submit" className={ui.primary} disabled={busy || !draft.title.trim()}>{busy ? 'Подождите…' : saveLabel}</button>}
        </div>
      </>}
    </footer>
  </Sheet>
}
