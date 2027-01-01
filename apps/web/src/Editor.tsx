import { useEffect, useRef, useState } from 'react'
import { CalendarPlus, Lightbulb, Trash2, X } from 'lucide-react'
import { channels, statuses, type ItemInput, type Status } from '@blog/shared'
import { channelName, clearFilters, statusName, today, useUI, type Editor as Entry } from './model'
import { useSave } from './api'
import { Platform } from './Icons'
import s from './App.module.scss'

export function Editor({ entry: { item, date } }: { entry: Entry }) {
  const { set, selected } = useUI()
  const dialog = useRef<HTMLDialogElement>(null)
  const [confirm, setConfirm] = useState(false)
  const [form, setForm] = useState<ItemInput>({
    title: item?.title ?? '', notes: item?.notes ?? '', channel: item?.channel ?? 'telegram',
    date, time: item?.date ? item.time : '10:00', status: item?.date ? item.status : 'planned',
  })
  const update = (patch: Partial<ItemInput>) => setForm(prev => ({ ...prev, ...patch }))
  const save = useSave()
  const close = () => { if (!save.isPending) set({ editor: null }) }
  useEffect(() => {
    const el = dialog.current!
    el.showModal()
    return () => el.close()
  }, [])
  const idea = form.date === null
  const moving = !!item && (item.date === null) !== idea
  const heading = idea ? (item ? 'Идея' : 'Новая идея') : (item?.date ? 'Публикация' : 'Новая публикация')
  function submit() {
    const data: ItemInput = { ...form, title: form.title.trim(), ...(idea && { time: null, status: 'draft' as const }) }
    save.mutate({ id: item?.id, data: confirm ? undefined : data }, { onSuccess: () => {
      if (confirm) return set({ editor: null })
      set({ editor: null, selected: form.date || selected, ...clearFilters,
        ...(!idea ? { page: 'calendar' as const } : moving ? { page: 'ideas' as const } : {}),
      })
    } })
  }

  return <dialog ref={dialog} className={s.dialog} aria-labelledby="dialog-title" onCancel={e => { e.preventDefault(); close() }} onClick={e => { if (e.target === e.currentTarget) close() }}>
    <form className="flex flex-col gap-5" onSubmit={e => { e.preventDefault(); submit() }}>
      <div className="flex items-center justify-between gap-2">
        <h2 id="dialog-title">{confirm ? `Удалить ${item?.date ? 'публикацию' : 'идею'}?` : heading}</h2>
        <button type="button" className={s.icon} aria-label="Закрыть" onClick={close}><X /></button>
      </div>
      {confirm ? <p className="break-words">«{item?.title}» нельзя будет восстановить.</p> : <>
        <label>Заголовок<input autoFocus required maxLength={140} placeholder={idea ? 'О чём хочется рассказать?' : 'Тема публикации'} value={form.title} onChange={e => update({ title: e.target.value })} /></label>
        <fieldset><legend>Площадка</legend><div className={`${s.platforms} flex flex-wrap gap-2`}>
          {channels.map(channel => <button key={channel} type="button" aria-pressed={channel === form.channel} onClick={() => update({ channel })}><Platform channel={channel}/>{channelName[channel]}</button>)}
        </div></fieldset>
        <label>Заметки<textarea rows={3} maxLength={10000} placeholder="Текст, ссылки, детали…" value={form.notes} onChange={e => update({ notes: e.target.value })}/></label>
        {!idea && <>
          <div className="grid grid-cols-2 gap-3">
            <label>Дата<input type="date" min="0001-01-01" max="9999-12-31" required value={form.date ?? ''} onChange={e => update({ date: e.target.value })}/></label>
            <label>Время<input type="time" value={form.time ?? ''} onChange={e => update({ time: e.target.value || null })}/></label>
          </div>
          <label>Статус<select value={form.status} onChange={e => update({ status: e.target.value as Status })}>{statuses.map(st => <option key={st} value={st}>{statusName[st]}</option>)}</select></label>
        </>}
        <button className={s.textButton} type="button" onClick={() => update({ date: idea ? (item?.date || (selected < today() ? today() : selected)) : null })}>
          {idea ? <><CalendarPlus/>Назначить дату публикации</> : <><Lightbulb/>В банк идей</>}
        </button>
      </>}
      {save.isError && <p role="alert">{save.error.message}</p>}
      <div className="flex items-center gap-2 border-t border-stone-200 pt-4">
        {item && !confirm && <button className={s.icon} type="button" aria-label="Удалить" onClick={() => setConfirm(true)}><Trash2/></button>}
        <button className={`${s.button} ml-auto`} type="button" onClick={() => confirm ? setConfirm(false) : close()}>Отмена</button>
        <button className={s.primary} disabled={save.isPending || (!confirm && !form.title.trim())}>{confirm ? 'Удалить' : moving && !idea ? 'Запланировать' : 'Сохранить'}</button>
      </div>
    </form>
  </dialog>
}
