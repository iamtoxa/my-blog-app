import { memo } from 'react'
import type { Card, ItemComment, ItemEvent } from '@blog/shared'
import { httpUrl } from './EditorDraft'
import { CommentList, Timeline } from './EditorSections'
import { useV2 } from './v2'
import ui from './App.module.scss'
import s from './ReviewCard.module.scss'

type Detail = { item: Card; comments: ItemComment[]; events: ItemEvent[] }

export const ReviewDetails = memo(function ReviewDetails({ id, timezone }: { id: string; timezone: string }) {
  const detail = useV2<Detail>('get_item_v2', { id })
  if (!detail.data) return detail.isError ? <div role="alert">
    <p>{detail.error.message}</p>
    <button className={ui.button} type="button" onClick={() => detail.refetch()}>Повторить</button>
  </div> : <p role="status">Загрузка подробностей…</p>

  const { item, comments, events } = detail.data
  return <div className={s.details}>
    {item.notes.trim() && <section><h3>Заметки</h3><p>{item.notes}</p></section>}
    {item.script?.trim() && <section><h3>Сценарий</h3><p>{item.script}</p></section>}
    {!!item.shotPlan.length && <section>
      <h3>План съёмки</h3>
      <ol>{item.shotPlan.map(shot => <li key={shot.id}>
        <strong>Кадр {shot.position}{shot.durationSec != null && ` · ${shot.durationSec} сек.`}</strong>
        <p>{shot.description}</p>
        {shot.audioOrLine && <p>Звук или реплика: {shot.audioOrLine}</p>}
        {shot.notes && <p>Примечания: {shot.notes}</p>}
      </li>)}</ol>
    </section>}
    {!!item.references.length && <section>
      <h3>Референсы</h3>
      <ul>{item.references.map(ref => <li key={ref.id}>{httpUrl(ref.url)
        ? <a href={ref.url} target="_blank" rel="noopener noreferrer">{ref.label}</a>
        : ref.label}</li>)}</ul>
    </section>}
    {!!item.tags.length && <section><h3>Метки</h3><p>{item.tags.join(' · ')}</p></section>}
    {item.decisionReason && !comments.some(c => c.body === item.decisionReason) &&
      <section><h3>Причина решения</h3><p>{item.decisionReason}</p></section>}
    <section><h3>Комментарии</h3><CommentList comments={comments} timezone={timezone}/></section>
    <Timeline item={item} events={events} timezone={timezone}/>
  </div>
})
