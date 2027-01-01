import { useRef, type ReactNode, type Ref } from 'react'
import { ArrowDown, ArrowUp, ChevronDown, Clapperboard, FileText, History, Link2, MessageSquare, Plus, Trash2, type LucideIcon } from 'lucide-react'
import { decisions, formats, priorities, stages, type Card, type ItemComment, type ItemEvent, type Reference, type Topic } from '@blog/shared'
import { decisionName, formatName, priorityName, stageName } from './labels'
import { statusName } from './model'
import { httpUrl, moveShot, nullable, type Draft } from './EditorDraft'
import ui from './App.module.scss'
import s from './Editor.module.scss'

export type Fields = { draft: Draft; update: (patch: Partial<Draft>) => void }

export function Section({ title, icon: Icon, hint, open, sectionRef, children }: {
  title: string; icon: LucideIcon; hint?: ReactNode; open?: boolean; sectionRef?: Ref<HTMLDetailsElement>; children: ReactNode
}) {
  return <details className={s.section} open={open} ref={sectionRef}>
    <summary><Icon/>{title}<span>{hint}</span><ChevronDown/></summary>
    <div className={s.content}>{children}</div>
  </details>
}

function Choice<T extends string>({ label, value, options, names, onChange, disabled }: {
  label: string; value: T | null; options: readonly T[]; names: Record<T, string>; onChange: (value: T | null) => void; disabled?: boolean
}) {
  return <label>{label}<select value={value ?? ''} disabled={disabled} onChange={e => onChange(options.find(v => v === e.target.value) ?? null)}>
    <option value="">Не указано</option>
    {options.map(v => <option key={v} value={v}>{names[v]}</option>)}
  </select></label>
}

export function Metadata({ draft, update, topics, published }: Fields & { topics: Topic[]; published: boolean }) {
  return <>
    <label>Заметки<textarea rows={3} maxLength={10000} placeholder="Текст, ссылки, детали…" value={draft.notes} onChange={e => update({ notes: e.target.value })}/></label>
    <div className={s.grid}>
      <Choice label="Формат" options={formats} names={formatName} value={draft.format} onChange={format => update({ format })}/>
      <label>Направление<select value={draft.topicId ?? ''} onChange={e => update({ topicId: e.target.value || null })}>
        <option value="">Не указано</option>
        {draft.topicId && !topics.some(t => t.id === draft.topicId) && <option value={draft.topicId}>Текущее направление</option>}
        {topics.filter(t => !t.archivedAt || t.id === draft.topicId).map(t => <option key={t.id} value={t.id}>{t.name}{t.archivedAt ? ' · архив' : ''}</option>)}
      </select></label>
      <Choice label="Приоритет" options={priorities} names={priorityName} value={draft.priority} onChange={priority => update({ priority })}/>
      <Choice label="Стадия производства" options={published ? stages : stages.filter(v => v !== 'published')} names={stageName}
        disabled={published} value={published ? 'published' : draft.productionStage} onChange={productionStage => update({ productionStage })}/>
    </div>
    <label>Метки<input placeholder="До 15 меток через запятую" value={draft.tags} onChange={e => update({ tags: e.target.value })}/></label>
  </>
}

export function Script({ draft, update }: Fields) {
  return <Section title="Сценарий" icon={FileText} hint={draft.script ? `${draft.script.length} зн.` : null}>
    <label>Хук<textarea rows={2} maxLength={500} placeholder="Первая фраза или визуальное начало" value={draft.hook ?? ''} onChange={e => update({ hook: e.target.value || null })}/></label>
    <label>Замысел<textarea rows={3} maxLength={2000} placeholder="Что заинтересует зрителя?" value={draft.premise ?? ''} onChange={e => update({ premise: e.target.value || null })}/></label>
    <label>Сценарий<textarea rows={9} maxLength={30000} placeholder="Реплики или тезисы · текст или Markdown" value={draft.script ?? ''} onChange={e => update({ script: e.target.value || null })}/></label>
    <div className={s.grid}>
      <label>Длительность, сек.<input type="number" min="0" step="any" inputMode="decimal" value={draft.estimatedDurationSec ?? ''}
        onChange={e => update({ estimatedDurationSec: e.target.value ? e.target.valueAsNumber : null })}/></label>
      <label>Работа, мин.<input type="number" min="0" inputMode="numeric" value={draft.effortMinutes ?? ''}
        onChange={e => update({ effortMinutes: e.target.value ? e.target.valueAsNumber : null })}/></label>
    </div>
  </Section>
}

export function Shots({ draft: { shotPlan }, update }: Fields) {
  const sequence = useRef(0)
  const patch = (i: number, values: Partial<Draft['shotPlan'][number]>) =>
    update({ shotPlan: shotPlan.map((shot, index) => index === i ? { ...shot, ...values } : shot) })
  return <Section title="План съёмки" icon={Clapperboard} hint={shotPlan.length}>
    {!shotPlan.length && <p className={s.muted}>Пока нет кадров.</p>}
    {shotPlan.map((shot, i) => <fieldset className={s.row} key={shot.rowKey} aria-label={`Кадр ${i + 1}`}>
      <div className={s.line}>
        <strong>Кадр {i + 1}</strong>
        <button type="button" className={ui.icon} disabled={!i} aria-label={`Кадр ${i + 1} выше`} onClick={() => update({ shotPlan: moveShot(shotPlan, i, i - 1) })}><ArrowUp/></button>
        <button type="button" className={ui.icon} disabled={i === shotPlan.length - 1} aria-label={`Кадр ${i + 1} ниже`} onClick={() => update({ shotPlan: moveShot(shotPlan, i, i + 1) })}><ArrowDown/></button>
        <button type="button" className={ui.icon} aria-label={`Удалить кадр ${i + 1}`} onClick={() => update({ shotPlan: shotPlan.filter(v => v !== shot) })}><Trash2/></button>
      </div>
      <label>Описание<textarea required maxLength={10000} rows={2} value={shot.description} onChange={e => patch(i, { description: e.target.value })}/></label>
      <label>Длительность кадра, сек.<input type="number" min="0" step="any" inputMode="decimal" value={shot.durationSec ?? ''}
        onChange={e => patch(i, { durationSec: e.target.value ? e.target.valueAsNumber : null })}/></label>
      <label>Звук или реплика<textarea maxLength={10000} rows={2} value={shot.audioOrLine ?? ''} onChange={e => patch(i, { audioOrLine: e.target.value || null })}/></label>
      <label>Примечания<textarea maxLength={10000} rows={2} value={shot.notes ?? ''} onChange={e => patch(i, { notes: e.target.value || null })}/></label>
    </fieldset>)}
    <button className={ui.button} type="button" disabled={shotPlan.length >= 500} onClick={() => update({ shotPlan: [...shotPlan, {
      rowKey: `new-${++sequence.current}`, position: shotPlan.length + 1, description: '', durationSec: null, audioOrLine: null, notes: null,
    }] })}><Plus/>Добавить кадр</button>
  </Section>
}

const referenceKinds = { inspiration: 'Вдохновение', source: 'Источник', own_asset: 'Свой материал', other: 'Другое' }
export function References({ draft: { references }, update }: Fields) {
  const sequence = useRef(0)
  const patch = (i: number, values: Partial<Reference>) =>
    update({ references: references.map((ref, index) => index === i ? { ...ref, ...values } : ref) })
  return <Section title="Референсы" icon={Link2} hint={`${references.length} / 30`}>
    {!references.length && <p className={s.muted}>Добавьте ссылку на пример, источник или свой материал.</p>}
    {references.map((ref, i) => <fieldset className={s.row} key={ref.rowKey} aria-label={`Референс ${i + 1}`}>
      <div className={s.line}>
        <strong>Референс {i + 1}</strong>
        {httpUrl(ref.url) && <a href={ref.url} target="_blank" rel="noopener noreferrer">Открыть</a>}
        <button type="button" className={ui.icon} aria-label={`Удалить референс ${i + 1}`} onClick={() => update({ references: references.filter(v => v !== ref) })}><Trash2/></button>
      </div>
      <label>Название<input required maxLength={500} value={ref.label} onChange={e => patch(i, { label: e.target.value })}/></label>
      <label>Ссылка<input type="url" required maxLength={4096} placeholder="https://" value={ref.url} onChange={e => patch(i, { url: e.target.value })}/></label>
      <label>Тип<select value={ref.kind} onChange={e => patch(i, { kind: e.target.value as Reference['kind'] })}>
        {Object.entries(referenceKinds).map(([v, name]) => <option value={v} key={v}>{name}</option>)}
      </select></label>
    </fieldset>)}
    <button className={ui.button} type="button" disabled={references.length >= 30} onClick={() => update({ references: [...references, {
      rowKey: `new-${++sequence.current}`, label: '', url: '', kind: 'inspiration',
    }] })}><Plus/>Добавить референс</button>
  </Section>
}

const commentKinds = { feedback: 'Отзыв', rationale: 'Обоснование', production: 'Производство', observation: 'Наблюдение', note: 'Заметка' }
const authors: Record<string, string> = { owner: 'Автор', producer: 'Продюсер', system: 'Система' }
const origins = { manual: 'Вручную', producer: 'Продюсер', import: 'Импорт', legacy: 'Старая запись' }
export function stamp(iso: string, timeZone?: string) {
  return new Date(iso).toLocaleString('ru', { timeZone: timeZone ?? 'UTC', dateStyle: 'medium', timeStyle: 'short' })
}

export function CommentList({ comments, timezone }: { comments: ItemComment[]; timezone?: string }) {
  if (!comments.length) return <p className={s.muted}>Комментариев пока нет.</p>
  return <>{comments.map(c => <article className={s.entry} key={c.id}>
    <strong>{authors[c.authorKind]} · {commentKinds[c.kind]}</strong>
    <time dateTime={c.createdAt}>{stamp(c.createdAt, timezone)} · {timezone ?? 'UTC'}</time>
    {c.withdrawnAt && <time dateTime={c.withdrawnAt}>Комментарий отозван · {stamp(c.withdrawnAt, timezone)} · {timezone ?? 'UTC'}</time>}
    <p>{c.withdrawnAt ? <s>{c.body}</s> : c.body}</p>
  </article>)}</>
}

export function Feedback({ draft, update, comments, timezone, body, setBody, append }: Fields & {
  comments?: ItemComment[]; timezone?: string; body: string; setBody: (body: string) => void; append: (kind: ItemComment['kind']) => void
}) {
  const kind = useRef<HTMLSelectElement>(null)
  return <Section title="Обратная связь" icon={MessageSquare} hint={comments?.length}>
    <div className={s.grid}>
      <Choice label="Решение" options={decisions} names={decisionName} value={draft.decision} onChange={decision => update({ decision })}/>
      <label>Оценка автора<select value={draft.authorRating ?? ''} onChange={e => update({ authorRating: e.target.value ? Number(e.target.value) : null })}>
        <option value="">Без оценки</option>
        {Array.from({ length: 11 }, (_, i) => <option key={i} value={i}>{i} / 10</option>)}
      </select></label>
    </div>
    <label>Причина решения<textarea rows={3} maxLength={4000} value={draft.decisionReason ?? ''} onChange={e => update({ decisionReason: e.target.value || null })}/></label>
    <h3>Комментарии</h3>
    {!comments ? <p className={s.muted}>Сохраните карточку, чтобы добавить комментарий.</p> : <>
      <CommentList comments={comments} timezone={timezone}/>
      <label>Тип комментария<select ref={kind} defaultValue="feedback">
        {Object.entries(commentKinds).map(([v, name]) => <option value={v} key={v}>{name}</option>)}
      </select></label>
      <label>Комментарий<textarea rows={3} maxLength={10000} value={body} onChange={e => setBody(e.target.value)}/></label>
      <button type="button" className={ui.button} disabled={!nullable(body)} onClick={() => append(kind.current!.value as ItemComment['kind'])}>Добавить комментарий</button>
    </>}
  </Section>
}

const eventFields: Record<string, [string, Record<string, string>]> = {
  decision: ['Решение', decisionName], decisionReason: ['Причина решения', {}], productionStage: ['Стадия', stageName], status: ['Статус', statusName],
  date: ['Дата', {}], time: ['Время', {}], authorRating: ['Оценка', {}], archivedAt: ['Архив', {}], publishedAt: ['Факт публикации', {}],
}
export function Timeline({ item, events, timezone }: { item?: Card; events: ItemEvent[]; timezone?: string }) {
  return <Section title="История" icon={History} hint={events.length}>
    {item && <p className={s.muted}>{origins[item.origin]} · версия {item.revision}<br/>Создано: {stamp(item.createdAt, timezone)} · {timezone ?? 'UTC'}<br/>Изменено: {stamp(item.updatedAt, timezone)} · {timezone ?? 'UTC'}</p>}
    {!events.length && <p className={s.muted}>Изменений пока нет.</p>}
    {events.map(event => {
      const [field, names] = eventFields[event.field] ?? [event.field, {}]
      const value = (v: string | null) => v === null ? '—' : names[v] ?? v
      return <article className={s.entry} key={event.id}>
        <strong>{field}: {value(event.oldValue)} → {value(event.newValue)}</strong>
        <time dateTime={event.timestamp}>{authors[event.source] ?? event.source} · {stamp(event.timestamp, timezone)} · {timezone ?? 'UTC'}</time>
      </article>
    })}
  </Section>
}
