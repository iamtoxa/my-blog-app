import { useEffect, useId, useState } from 'react'
import { create } from 'zustand'
import { ArrowLeft, ChevronRight, Link2, Pencil, Plus, Unlink } from 'lucide-react'
import type { CardSummary } from '@blog/shared'
import { useCommand, useV2 } from './v2'
import { channelName, useUI } from './model'
import { age, metrics, pointName, sourceName, Status, utc, type Source } from './AnalyticsShared'
import app from './App.module.scss'
import s from './Experiments.module.scss'

const states = { draft: 'Черновик', active: 'Идёт', concluded: 'Завершён', cancelled: 'Отменён' }
const variants = { control: 'Контроль', test: 'Тест', unspecified: 'Без варианта' }
const metricNames: Record<string, string> = { ...metrics, savesPerView: 'Сохранения / просмотры',
  sharesPerView: 'Репосты / просмотры', savesPerReach: 'Сохранения / охват', sharesPerReach: 'Репосты / охват' }
const metricName = (key: string) => Object.hasOwn(metricNames, key) ? metricNames[key] : key
const format = new Intl.NumberFormat('ru', { maximumSignificantDigits: 6 })
const number = (value: number | null) => value === null ? 'Нет данных' : format.format(value)
type Experiment = {
  id: string; title: string; hypothesis: string; targetMetric: string; targetCheckpoint: 'h24' | 'h72' | 'd7'
  comparisonRule: string; successCondition: string; status: keyof typeof states; revision: number
  startedAt: string | null; endedAt: string | null; result: string | null; conclusion: string | null; nextAction: string | null
}
type List = { experiments: Experiment[]; nextCursor: string | null }
type Link = { experimentId: string; itemId: string; variant: keyof typeof variants; note: string | null }
type CardLink = Link & Pick<Experiment, 'title' | 'hypothesis' | 'status'>
type Evidence = {
  sampleSize: number; warnings: string[]; method: string
  groups: { variant: Link['variant']; platform: string; accountId: string | null; source: Source; sampleSize: number; mean: number | null }[]
  observations: { itemId: string; source: Source; ageMinutes: number; capturedAt: string; value: number | null; qualityNote: string | null }[]
}
type Detail = {
  experiment: Experiment; links: (Link & Pick<CardSummary, 'title' | 'date' | 'channel' | 'status'>)[]
  summary: Evidence & { history: { actor: 'owner' | 'producer' | 'system'; recordedAt: string; experiment: Experiment; evidence: { summary: Evidence } }[] }
}

function usePage() {
  const [pages, set] = useState<string[]>([])
  const cursor = pages.at(-1)
  return {
    params: { limit: 12, ...(cursor && { cursor }) }, reset: () => set([]),
    controls: (next?: string | null) => (cursor || next) && <div className={s.row}>
      <button type="button" className={app.button} disabled={!cursor} onClick={() => set(pages.slice(0, -1))}>Назад</button>
      <span>Стр. {pages.length + 1}</span>
      <button type="button" className={app.button} disabled={!next} onClick={() => next && set([...pages, next])}>Далее</button>
    </div>,
  }
}

function Badge({ status }: Pick<Experiment, 'status'>) {
  return <span className={s.badge} data-state={status}>{states[status]}</span>
}

const useExperimentLink = create<{ id: string | null }>(() => ({ id: null }))
export function openExperiment(id: string) {
  useExperimentLink.setState({ id })
  useUI.getState().navigate('experiments')
}

export function Experiments() {
  const [view, setView] = useState(() => useExperimentLink.getState().id)
  useEffect(() => { useExperimentLink.setState({ id: null }) }, [])
  const [status, setStatus] = useState('')
  const [topicId, setTopicId] = useState('')
  const page = usePage()
  const topics = useV2<{ topics: { id: string; name: string }[] }>('list_topics', { includeArchived: true })
  const list = useV2<List>('list_experiments', { ...page.params, ...(status && { status }), ...(topicId && { topicId }) }, !view)
  const back = () => setView(null)
  if (view === 'new') return <section className={s.screen}>
    <h1>Новый эксперимент</h1><Edit cancel={back} done={id => { page.reset(); setView(id) }}/>
  </section>
  if (view) return <Details key={view} id={view} back={back}/>
  return <section className={s.screen}>
    <header className={s.row}><h1>Эксперименты</h1>
      <button type="button" className={app.primary} onClick={() => setView('new')}><Plus/>Новый эксперимент</button>
    </header>
    <div className={s.filters}>
      <select aria-label="Состояние эксперимента" value={status} onChange={e => { setStatus(e.target.value); page.reset() }}>
        <option value="">Все состояния</option>{Object.entries(states).map(([key, name]) => <option value={key} key={key}>{name}</option>)}
      </select>
      <select aria-label="Тема связанных карточек" value={topicId} onChange={e => { setTopicId(e.target.value); page.reset() }}>
        <option value="">Все темы карточек</option>{topics.data?.topics.map(t => <option key={t.id} value={t.id}>{t.name}</option>)}
      </select>
    </div>
    <Status query={topics}/><Status query={list}/>
    {list.data?.experiments.length === 0 && <div className={s.empty}>
      <img src="/art/notebook.svg" alt=""/>
      <h2>{status || topicId ? 'Нет экспериментов с такими фильтрами' : 'Что хочется проверить?'}</h2>
      <p>Сформулируйте гипотезу, выберите метрику и добавьте карточки для сравнения.</p>
    </div>}
    <div className={s.grid}>{list.data?.experiments.map(e => <button key={e.id} type="button" className={s.entry} onClick={() => setView(e.id)}>
      <span className={s.row}><Badge status={e.status}/><ChevronRight/></span>
      <strong>{e.title}</strong><span className={s.preview}>{e.hypothesis}</span>
      <span className={s.criterion}>{metricName(e.targetMetric)} · {pointName[e.targetCheckpoint]}</span>
    </button>)}</div>
    {page.controls(list.data?.nextCursor)}
  </section>
}

type EditProps = { original?: Experiment; deciding?: boolean; cancel: () => void; done: (id: string) => void; refresh?: () => void }
function Edit({ original, deciding, cancel, done, refresh }: EditProps) {
  // Keep the baseline revision and the draft together, even when a background read finishes.
  const [base] = useState(original)
  const [key] = useState(() => crypto.randomUUID())
  const command = useCommand<{ experiment: Experiment }>()
  const [expectedRevision, setRevision] = useState(base?.revision)
  const changed = original?.revision !== expectedRevision
  const date = (value?: string | null) => value?.replace(/Z$/, '') ?? ''
  function submit(form: HTMLFormElement) {
    const data: Record<string, string | null> = {}
    for (const [field, raw] of new FormData(form)) {
      const value = String(raw).trim()
      data[field] = value && (field === 'startedAt' || field === 'endedAt') ? new Date(`${value}Z`).toISOString() : value || null
    }
    const changes = Object.fromEntries(Object.entries(data).filter(([field, value]) => value !== base?.[field as keyof Experiment]))
    if (base && !deciding && !Object.keys(changes).length) return cancel()
    const name = !base ? 'create_experiment' : deciding ? 'conclude_experiment' : 'update_experiment'
    const input = base ? { id: base.id, expectedRevision, ...(deciding ? data : { changes }) } : { ...data, idempotencyKey: key }
    command.mutate({ name, input }, { onSuccess: ({ experiment }) => done(experiment.id) })
  }
  return <form className={s.panel} onSubmit={event => { event.preventDefault(); submit(event.currentTarget) }}>
    {deciding ? <>
      <h2>Зафиксировать вывод</h2>
      <p>Число наблюдений и ограничения выборки сохранятся вместе с выводом.</p>
      <label>Результат и ограничения<textarea name="result" rows={3} required maxLength={10000} defaultValue={base?.result ?? ''}/></label>
      <label>Вывод<textarea name="conclusion" rows={3} required maxLength={10000} defaultValue={base?.conclusion ?? ''}/></label>
      <label>Следующий шаг<textarea name="nextAction" rows={2} maxLength={10000} defaultValue={base?.nextAction ?? ''}/></label>
    </> : <>
      <label>Название<input name="title" required maxLength={140} defaultValue={base?.title}/></label>
      <label>Гипотеза<textarea name="hypothesis" required rows={3} maxLength={10000} defaultValue={base?.hypothesis} placeholder="Что изменится и почему?"/></label>
      <div className={s.pair}>
        <label>Метрика<select name="targetMetric" defaultValue={base?.targetMetric ?? 'savesPerView'}>
          {base && !Object.hasOwn(metricNames, base.targetMetric) && <option>{base.targetMetric}</option>}
          {Object.entries(metricNames).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
        </select></label>
        <label>Возраст публикации<select name="targetCheckpoint" defaultValue={base?.targetCheckpoint ?? 'h72'}>
          <option value="h24">24 ч ± 6 ч</option><option value="h72">72 ч ± 12 ч</option><option value="d7">7 дней ± 24 ч</option>
        </select></label>
      </div>
      <label>Правило сравнения<textarea name="comparisonRule" required maxLength={10000} defaultValue={base?.comparisonRule} placeholder="Какие группы сравним и сколько нужно публикаций?"/></label>
      <label>Условие успеха<textarea name="successCondition" required maxLength={10000} defaultValue={base?.successCondition} placeholder="Какой результат подтвердит гипотезу?"/></label>
      <label>Состояние<select name="status" defaultValue={base?.status ?? 'draft'}>
        {Object.entries(states).map(([key, name]) => (key !== 'concluded' || base?.status === key) && <option key={key} value={key}>{name}</option>)}
      </select></label>
      <div className={s.pair}>
        <label>Начало · UTC<input name="startedAt" type="datetime-local" step="any" defaultValue={date(base?.startedAt)}/></label>
        <label>Окончание · UTC<input name="endedAt" type="datetime-local" step="any" defaultValue={date(base?.endedAt)}/></label>
      </div>
    </>}
    {(command.error || changed) && <div role="alert">{changed ? 'Есть новая версия. Сверьте изменения перед повторным редактированием.' : command.error?.message}
      {changed && original ? <button className={app.button} type="button" onClick={() => {
        setRevision(original.revision)
        command.reset()
      }}>Продолжить с версией {original.revision}</button> : refresh &&
        <button className={app.button} type="button" onClick={refresh}>Перечитать без сброса текста</button>}
    </div>}
    <div className={s.row}>
      <button type="button" className={app.button} onClick={cancel} disabled={command.isPending}>Отмена</button>
      <button className={app.primary} disabled={command.isPending || changed}>{deciding ? 'Сохранить вывод' : 'Сохранить'}</button>
    </div>
  </form>
}

function Result({ experiment: e }: { experiment: Experiment }) {
  return <dl className={s.facts}>
    {e.result && <><dt>Результат</dt><dd>{e.result}</dd></>}
    {e.conclusion && <><dt>Вывод</dt><dd>{e.conclusion}</dd></>}
    {e.nextAction && <><dt>Следующий шаг</dt><dd>{e.nextAction}</dd></>}
  </dl>
}

function Samples({ data }: { data: Evidence }) {
  return <div className={s.stack}>
    <b>Карточек с измерениями: {data.sampleSize}</b>
    <p className={s.muted}>{data.method}</p>
    <div className={s.samples}>{data.groups.map((g, index) => <div key={index} data-variant={g.variant}>
      <small>{sourceName[g.source]} · {g.platform} · {g.accountId ?? 'Аккаунт неизвестен'}</small>
      <span>{variants[g.variant]} · n = {g.sampleSize}</span><strong>{number(g.mean)}</strong>
    </div>)}</div>
    {!!data.warnings.length && <ul className={s.warning}>{data.warnings.map(w => <li key={w}>{w}</li>)}</ul>}
  </div>
}

function Details({ id, back }: { id: string; back: () => void }) {
  const query = useV2<Detail>('get_experiment', { id })
  const [mode, setMode] = useState<'edit' | 'decision' | null>(null)
  const close = () => setMode(null)
  const e = query.data?.experiment
  const summary = query.data?.summary
  return <section className={s.screen}>
    <div className={s.row}><button type="button" className={app.button} onClick={back} disabled={!!mode}><ArrowLeft/>Эксперименты</button>
      {e && <Badge status={e.status}/>}
    </div>
    <Status query={query}/>
    {query.data && e && summary && <>
      <h1>{e.title}</h1>
      <div className={s.layout}>
        <div className={s.stack}>
          <section className={s.sheet}>
            <div className={s.row}><h2>Гипотеза</h2>
              {!mode && <button type="button" className={app.button} onClick={() => setMode('edit')}><Pencil/>Изменить</button>}
            </div>
            <p>{e.hypothesis}</p>
            <dl className={s.facts}>
              <dt>Критерий · {pointName[e.targetCheckpoint]}</dt><dd>{metricName(e.targetMetric)}</dd>
              <dt>Правило сравнения</dt><dd>{e.comparisonRule}</dd>
              <dt>Условие успеха</dt><dd>{e.successCondition}</dd>
              {e.startedAt && <><dt>Начало</dt><dd>{utc(e.startedAt)}</dd></>}
              {e.endedAt && <><dt>Окончание</dt><dd>{utc(e.endedAt)}</dd></>}
            </dl>
          </section>
          {mode === 'edit' && <Edit original={e} cancel={close} done={close} refresh={query.refetch}/>}
          <section className={s.panel}>
            <h2>Сравнение · {pointName[e.targetCheckpoint]}</h2><b>{metricName(e.targetMetric)}</b>
            <Samples data={summary}/>
          </section>
          <section className={s.panel}>
            <h2>Решение</h2>
            {e.result || e.conclusion || e.nextAction ? <Result experiment={e}/> : <p className={s.muted}>Вывод пока не сделан.</p>}
            {!mode && <button className={app.primary} type="button" onClick={() => setMode('decision')}>{e.status === 'concluded' ? 'Уточнить вывод' : 'Подвести итог'}</button>}
            {summary.history[0] && <p className={s.muted}>Карточек с измерениями на момент вывода: {summary.history[0].evidence.summary.sampleSize}</p>}
            {!!summary.history.length && <details><summary>История выводов · {summary.history.length}</summary>
              {summary.history.map(h => <article key={h.experiment.revision} className={s.record}>
                <small>{{ owner: 'Автор', producer: 'Продюсер', system: 'Система' }[h.actor]} · {utc(h.recordedAt)}</small>
                <Result experiment={h.experiment}/>
                <b>{metricName(h.experiment.targetMetric)} · {pointName[h.experiment.targetCheckpoint]}</b>
                <Samples data={h.evidence.summary}/>
              </article>)}
            </details>}
          </section>
          {mode === 'decision' && <Edit deciding original={e} cancel={close} done={close} refresh={query.refetch}/>}
        </div>
        <section className={s.panel}>
          <h2>Карточки · {query.data.links.length}</h2>
          <Picker experimentId={id} linked={query.data.links.map(l => l.itemId)}/>
          {!query.data.links.length && <p className={s.muted}>Добавьте идеи или публикации, чтобы сравнить результаты.</p>}
          {query.data.links.map(link => {
            const rows = summary.observations.filter(row => row.itemId === link.itemId)
            return <article className={s.record} key={link.itemId}>
              <small>{channelName[link.channel]} · {link.date ?? 'Идея'}</small>
              <b>{link.title}</b>
              <LinkRow link={link}/>
              {!rows.length && <small>Нет замера в выбранном окне</small>}
              {rows.map(row => <div key={row.source} className={s.measure}>
                <span>{sourceName[row.source]} · {age(row.ageMinutes)}</span><b>{number(row.value)}</b>
                <small>{utc(row.capturedAt)}</small>{row.qualityNote && <p>{row.qualityNote}</p>}
              </div>)}
            </article>
          })}
        </section>
      </div>
    </>}
  </section>
}

function LinkRow({ link }: { link: Link }) {
  const [editing, setEditing] = useState(false)
  const command = useCommand()
  const { itemId, experimentId } = link
  return editing ? <LinkFields link={link} itemId={itemId} experimentId={experimentId} close={() => setEditing(false)}/> : <>
    <div className={s.row}><span>{variants[link.variant]}</span>
      <button type="button" className={app.textButton} onClick={() => setEditing(true)}>Изменить связь</button>
      <button type="button" className={app.icon} disabled={command.isPending} aria-label="Убрать связь" onClick={() => {
        if (window.confirm('Убрать связь с экспериментом? Карточка сохранится.')) {
          command.mutate({ name: 'unlink_experiment_item', input: { itemId, experimentId } })
        }
      }}><Unlink/></button>
    </div>
    {link.note && <p>{link.note}</p>}{command.error && <p role="alert">{command.error.message}</p>}
  </>
}

function LinkFields({ itemId, experimentId, link, close }: { itemId: string; experimentId: string; link?: Link; close: () => void }) {
  const command = useCommand()
  const [variant, setVariant] = useState(link?.variant ?? 'unspecified')
  const [note, setNote] = useState(link?.note ?? '')
  return <div className={s.stack}>
    <label>Вариант<select value={variant} onChange={e => setVariant(e.target.value as Link['variant'])}>
      {Object.entries(variants).map(([key, value]) => <option key={key} value={key}>{value}</option>)}
    </select></label>
    <label>Заметка к связи<textarea maxLength={10000} value={note} onChange={e => setNote(e.target.value)}/></label>
    {command.error && <p role="alert">{command.error.message}</p>}
    <div className={s.row}>
      <button type="button" className={app.button} disabled={command.isPending} onClick={close}>Отмена</button>
      <button type="button" className={app.primary} disabled={command.isPending} onClick={() => command.mutate({
        name: 'link_experiment_item', input: { itemId, experimentId, variant, note: note.trim() || null },
      }, { onSuccess: close })}>{link ? 'Сохранить связь' : 'Связать'}</button>
    </div>
  </div>
}

function Picker({ itemId, experimentId, linked }: { itemId?: string; experimentId?: string; linked: string[] }) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const [choice, setChoice] = useState('')
  const page = usePage()
  const cards = useV2<{ items: CardSummary[]; nextCursor: string | null }>('list_items_v2',
    { ...page.params, ...(search.trim() && { search: search.trim() }) }, open && !!experimentId)
  const list = useV2<List>('list_experiments', page.params, open && !!itemId)
  const query = itemId ? list : cards
  const choices = itemId ? list.data?.experiments.map(e => ({ id: e.id, label: `${e.title} · ${states[e.status]}` }))
    : cards.data?.items.map(c => ({ id: c.id, label: `${c.title} · ${channelName[c.channel]} · ${c.date ?? 'Идея'}` }))
  const close = () => { setOpen(false); setChoice(''); setSearch(''); page.reset() }
  return <div className={s.stack}>
    <button type="button" className={app.textButton} aria-expanded={open} onClick={() => open ? close() : setOpen(true)}>
      <Link2/>{open ? 'Закрыть выбор' : itemId ? 'Связать с экспериментом' : 'Добавить карточку'}
    </button>
    {open && <>
      {experimentId && <label>Поиск карточки<input type="search" maxLength={500} value={search} onChange={e => { setSearch(e.target.value); setChoice(''); page.reset() }}/></label>}
      <Status query={query}/>
      {choices && <label>{itemId ? 'Эксперимент' : 'Карточка'}<select value={choice} onChange={e => setChoice(e.target.value)}>
        <option value="">{choices.length ? 'Выберите из списка' : 'Ничего не найдено'}</option>
        {choices.map(c => <option key={c.id} value={c.id} disabled={linked.includes(c.id)}>{c.label}</option>)}
      </select></label>}
      {!choice && page.controls(query.data?.nextCursor)}
      {choice && <LinkFields key={choice} itemId={itemId ?? choice} experimentId={experimentId ?? choice} close={close}/>}
    </>}
  </div>
}

export function ExperimentLinks({ itemId }: { itemId: string }) {
  const heading = useId()
  const item = useV2<{ experiments: CardLink[] }>('get_item_v2', { id: itemId })
  const links = item.data?.experiments
  return <section className={s.links} aria-labelledby={heading}>
    <h3 id={heading}>Эксперименты</h3><Status query={item}/>
    {links?.map(link => <article key={link.experimentId} className={s.record}>
      <Badge status={link.status}/><b>{link.title}</b><p>{link.hypothesis}</p><LinkRow link={link}/>
    </article>)}
    {links && !links.length && <p className={s.muted}>Нет связанных гипотез</p>}
    <Picker key={itemId} itemId={itemId} linked={links?.map(l => l.experimentId) ?? []}/>
  </section>
}
