import { useId, useRef, useState, type ReactNode } from 'react'
import { channels, formats, type CardSummary, type Channel } from '@blog/shared'
import { channelName } from './model'
import { useCommand, useV2 } from './v2'
import { accountKeys, accountMetrics, formatLabel, metricKeys, metrics, SourceOptions, Status, utc, type Source } from './AnalyticsShared'
import s from './Analytics.module.scss'

type Values = Record<string, string>
type Saved = { action: 'created' | 'updated' | 'unchanged'; item?: { title: string }; snapshot?: { capturedAt: string } }
const actionName = { created: 'Добавлено', updated: 'Обновлено', unchanged: 'Уже сохранено' }
const timestamp = (value: string) => new Date(`${value}Z`).toISOString()

// A measurement can live inside the editor's form. Give its controls a separate,
// unbound form owner so validation and FormData never leak into the editor.
function Entry({ name, label, build, children, onSaved }: {
  name: string; label: string; build: (values: Values) => object
  children: (owner: string) => ReactNode; onSaved?: () => void
}) {
  const owner = useId()
  const fields = useRef<HTMLFieldSetElement>(null)
  const attempt = useRef<{ body: string; key: string } | null>(null)
  const command = useCommand<Saved>()
  const [problem, setProblem] = useState('')
  const [receipt, setReceipt] = useState('')
  const [version, setVersion] = useState(0)

  function submit() {
    const values: Values = {}
    setProblem('')
    setReceipt('')
    for (const field of fields.current!.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')) {
      if (!field.name || field.disabled) continue
      if (!field.reportValidity()) return
      if (field.value.trim()) values[field.name] = field.name === 'caption' ? field.value : field.value.trim()
      else if (field.required) return setProblem('Заполните обязательные поля без пустых строк.')
    }
    let input: object
    try { input = build(values) } catch (error) {
      return setProblem(error instanceof Error ? error.message : 'Проверьте значения.')
    }
    const body = JSON.stringify(input)
    if (attempt.current?.body !== body) attempt.current = { body, key: crypto.randomUUID() }
    command.mutate({ name, input: { ...input, idempotencyKey: attempt.current.key } }, {
      onSuccess: result => {
        attempt.current = null
        setReceipt(`${actionName[result.action]} · ${result.item?.title ?? utc(result.snapshot?.capturedAt)}`)
        setVersion(v => v + 1)
        onSaved?.()
      },
    })
  }
  return <div className={s.stack} onKeyDown={e => {
    if (e.key === 'Enter' && e.target instanceof HTMLInputElement) { e.preventDefault(); e.stopPropagation() }
  }}>
    <fieldset className={s.stack} key={version} ref={fields} disabled={command.isPending} onChange={() => setReceipt('')}>
      {children(owner)}
      <button type="button" className={s.primary} onClick={submit}>{command.isPending ? 'Сохранение…' : label}</button>
    </fieldset>
    {problem ? <p role="alert">{problem}</p> : command.error && <p role="alert">{command.error.message} Проверьте историю перед повтором. Введённые данные сохранены в полях.</p>}
    {receipt && <p className={s.success} role="status">{receipt}</p>}
  </div>
}

function TimeField({ owner, name, label, optional }: { owner: string; name: string; label: string; optional?: boolean }) {
  return <label>{label} · UTC{!optional && ' *'}<input form={owner} name={name} type="datetime-local" step="0.001" required={!optional}/></label>
}
function Numbers({ owner, labels }: { owner: string; labels: Record<string, string> }) {
  return <div className={s.numbers}>{Object.entries(labels).map(([name, label]) => {
    const fraction = /Pct$|Ms$|Sec$/.test(name)
    const capped = name === 'nonFollowerReachPct' || name === 'skipRatePct'
    return <label key={name}>{label}<input form={owner} name={name} type="number" placeholder="—"
      inputMode={fraction ? 'decimal' : 'numeric'} min={0} step={fraction ? 'any' : 1}
      max={capped ? 100 : fraction ? undefined : Number.MAX_SAFE_INTEGER}/></label>
  })}</div>
}

type Account = { platform: Channel; accountId: string }
type Measurement = ({ itemId: string } | Account) & { source?: Source | ''; onSaved?: () => void }
export function MeasurementEntry(props: Measurement) {
  const publication = 'itemId' in props
  function build(values: Values) {
    const names = publication ? metricKeys : accountKeys
    const provided = names.filter(key => values[key] != null)
    if (!provided.length && !(publication && values.isPossibleTrial)) throw new Error('Укажите хотя бы один измеренный показатель.')
    const data = Object.fromEntries(provided.map(key => [key, Number(values[key])]))
    const common = { ...data, source: values.source, capturedAt: timestamp(values.capturedAt), sourceRef: values.sourceRef ?? null }
    if (publication) {
      if (data.durationSec != null && data.durationSec <= 0) throw new Error('Длительность должна быть больше нуля.')
      return { ...common, itemId: props.itemId, qualityNote: values.qualityNote ?? null,
        isPossibleTrial: values.isPossibleTrial ? values.isPossibleTrial === 'yes' : null }
    }
    const { periodStart, periodEnd } = values
    if (periodStart || periodEnd || accountKeys.slice(3).some(key => values[key])) {
      if (!periodStart || !periodEnd || timestamp(periodStart) >= timestamp(periodEnd)) throw new Error('Для статистики за период укажите начало и конец интервала по UTC.')
    }
    return { ...common, platform: props.platform, accountId: props.accountId, accountHandle: values.accountHandle ?? null,
      periodStart: periodStart ? timestamp(periodStart) : null, periodEnd: periodEnd ? timestamp(periodEnd) : null }
  }
  return <Entry name={publication ? 'upsert_publication_snapshot' : 'upsert_account_snapshot'} label="Сохранить замер" build={build} onSaved={props.onSaved}>
    {owner => <>
      <p className={s.muted}>Укажите время фактического замера, не загрузки отчёта. Пустое поле — нет данных, 0 — измеренный ноль.</p>
      <div className={s.fields}>
        <TimeField owner={owner} name="capturedAt" label="Замер"/>
        <label>Источник *<select form={owner} name="source" defaultValue={props.source || 'manual'}><SourceOptions/></select></label>
        <label>Ссылка или ID отчёта<input form={owner} name="sourceRef"/></label>
      </div>
      {publication ? <>
        <p className={s.muted}>Контрольная точка определяется по возрасту публикации автоматически.</p>
        <Numbers owner={owner} labels={metrics}/>
        <label>Возможный пробный показ<select form={owner} name="isPossibleTrial">
          <option value="">Неизвестно</option><option value="yes">Да, по данным источника</option><option value="no">Нет</option>
        </select></label>
        <label>Оговорки к данным<textarea rows={2} form={owner} name="qualityNote" placeholder="Например, поддержка знакомых или неполные данные Insights"/></label>
      </> : <>
        <label>Имя аккаунта<input form={owner} name="accountHandle" placeholder="@…"/></label>
        <strong>На момент замера</strong>
        <Numbers owner={owner} labels={Object.fromEntries(accountKeys.slice(0, 3).map(key => [key, accountMetrics[key]]))}/>
        <strong>За интервал отчёта</strong>
        <div className={s.fields}><TimeField optional owner={owner} name="periodStart" label="Начало"/><TimeField optional owner={owner} name="periodEnd" label="Конец"/></div>
        <Numbers owner={owner} labels={Object.fromEntries(accountKeys.slice(3).map(key => [key, accountMetrics[key]]))}/>
      </>}
    </>}
  </Entry>
}

function TargetPicker({ platform, owner }: { platform: Channel; owner: string }) {
  const [link, setLink] = useState(false)
  const [search, setSearch] = useState('')
  const [cursors, setCursors] = useState<string[]>([])
  const cursor = cursors.at(-1)
  const query = useV2<{ items: CardSummary[]; nextCursor: string | null }>('list_items_v2', {
    kind: 'publication', channel: platform, status: 'planned', sort: 'date_asc', limit: 25,
    ...(search.trim() && { search: search.trim() }), ...(cursor && { cursor }),
  }, link)
  const next = query.data?.nextCursor
  return <div className={s.stack}>
    <label className={s.check}><input form={owner} type="checkbox" checked={link} onChange={e => setLink(e.target.checked)}/>Привязать к запланированной записи</label>
    {link && <>
      <label>Поиск в плане<input type="search" form={owner} value={search} onChange={e => { setSearch(e.target.value); setCursors([]) }}/></label>
      <Status query={query}/>
      <label>Запись, которая станет опубликованной *<select key={JSON.stringify([search, cursor])} required form={owner} name="targetItemId" defaultValue="">
        <option value="">Выберите запись</option>
        {query.data?.items.map(item => <option key={item.id} value={item.id}>{item.date} · {item.title} · {item.id}</option>)}
      </select></label>
      {query.data && !query.data.items.length && <p className={s.muted}>В плане нет подходящих записей.</p>}
      <div className={s.line}>
        {cursor && <button type="button" className={s.link} onClick={() => setCursors(cursors.slice(0, -1))}>Назад</button>}
        {next && <button type="button" className={s.link} onClick={() => setCursors([...cursors, next])}>Дальше</button>}
      </div>
    </>}
  </div>
}

export function MediaEntry({ platform, accountId }: Account) {
  const [channel, setChannel] = useState(platform)
  function build(values: Values) {
    if (!/^https?:\/\//i.test(values.permalink)) throw new Error('Нужна ссылка HTTP или HTTPS.')
    return { ...values, publishedAt: timestamp(values.publishedAt) }
  }
  return <Entry name="upsert_published_media" label="Импортировать публикацию" build={build}>
    {owner => <>
      <p className={s.muted}>Только учёт уже вышедших публикаций. Повторный импорт обновит данные площадки, а не авторские заметки. Для карусели укажите ID контейнера.</p>
      <div className={s.fields}>
        <label>Площадка *<select form={owner} name="platform" value={channel} onChange={e => setChannel(e.target.value as Channel)}>{channels.map(c => <option key={c} value={c}>{channelName[c]}</option>)}</select></label>
        <label>ID аккаунта *<input key={channel} form={owner} name="accountId" defaultValue={channel === platform ? accountId : ''} required/></label>
        <label>Имя аккаунта<input form={owner} name="accountHandle" maxLength={255} placeholder="@…"/></label>
        <label>ID медиа *<input form={owner} name="mediaId" required/></label>
        <label>Ссылка на оригинал *<input form={owner} type="url" name="permalink" required placeholder="https://…"/></label>
        <TimeField owner={owner} name="publishedAt" label="Опубликовано"/>
        <label>Формат *<select form={owner} name="format" required defaultValue=""><option value="">Выберите формат</option>{formats.map(f => <option key={f} value={f}>{formatLabel(f)}</option>)}</select></label>
        <label>Рабочий заголовок<input form={owner} name="title" maxLength={140}/></label>
      </div>
      <label>Оригинальная подпись<textarea form={owner} name="caption" maxLength={10000} rows={3}/></label>
      <TargetPicker key={channel} platform={channel} owner={owner}/>
    </>}
  </Entry>
}
