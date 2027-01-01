import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Plus, ShieldCheck } from 'lucide-react'
import { inboxScopes, type Settings, type Topic } from '@blog/shared'
import { request, type Session } from './api'
import { useCommand, useV2 } from './v2'
import { weekdays } from './model'
import { QueryStatus } from './Workspace'
import { Notifications } from './Notifications'
import { InboxHealthPanel } from './InboxHealthPanel'
import ui from './App.module.scss'
import s from './SettingsPage.module.scss'

function Plan({ settings }: { settings: Settings }) {
  const [changes, set] = useState<Partial<Settings>>({})
  const value = { ...settings, ...changes }
  const save = useCommand()
  return <form className={s.panel} onSubmit={e => {
    e.preventDefault()
    save.mutate({ name: 'update_blog_settings', input: { changes } }, { onSuccess: () => set({}) })
  }}>
    <h2>Редакционный план</h2>
    <fieldset disabled={save.isPending}>
      <label>Название блога<input required maxLength={140} value={value.name} onChange={e => set({ ...changes, name: e.target.value })}/></label>
      <label>Часовой пояс IANA<input required list="zones" value={value.timezone} onChange={e => set({ ...changes, timezone: e.target.value })}/></label>
      <datalist id="zones">{Intl.supportedValuesOf('timeZone').map(t => <option value={t} key={t}/>)}</datalist>
      <label>Старт текущего формата<input required type="date" value={value.officialStartDate} onChange={e => set({ ...changes, officialStartDate: e.target.value })}/></label>
      <label>Публикаций в неделю<input required type="number" min="0" value={value.weeklyTarget} onChange={e => set({ ...changes, weeklyTarget: Number(e.target.value) })}/></label>
      <div>Дни отдыха</div>
      <div className={s.week}>{weekdays.map((day, i) => {
        const active = value.restWeekdays.includes(i + 1)
        return <button key={day} type="button" aria-pressed={active} onClick={() => set({ ...changes, restWeekdays: active
          ? value.restWeekdays.filter(n => n !== i + 1) : [...value.restWeekdays, i + 1] })}>{day}</button>
      })}</div>
      <p>Перо предупредит о выходном, но не запретит поставить публикацию.</p>
      <button className={ui.primary} disabled={!Object.keys(changes).length}>Сохранить настройки</button>
    </fieldset>
    {save.isError && <p role="alert">{save.error.message}</p>}
    {save.isSuccess && !Object.keys(changes).length && <p role="status">Настройки сохранены</p>}
  </form>
}
function TopicEditor({ topic, close }: { topic?: Topic; close: () => void }) {
  const save = useCommand()
  const [patch, set] = useState<Partial<Topic>>({})
  const value = { ...topic, ...patch }
  function update(input: object) {
    save.mutate({ name: 'upsert_topic', input: { id: topic?.id, ...input } }, { onSuccess: close })
  }
  return <form onSubmit={e => { e.preventDefault(); update(patch) }}>
    <fieldset disabled={save.isPending}>
      <label>Направление<input autoFocus required maxLength={140} value={value.name ?? ''} onChange={e => set({ ...patch, name: e.target.value })}/></label>
      <label>Описание<textarea maxLength={4000} value={value.description ?? ''} onChange={e => set({ ...patch, description: e.target.value })}/></label>
      <div className="grid grid-cols-2 gap-3">
        <label>Цвет<input type="color" value={value.color ?? '#ef563a'} onChange={e => set({ ...patch, color: e.target.value })}/></label>
        <label>Порядок<input type="number" required value={value.sortOrder ?? 0} onChange={e => set({ ...patch, sortOrder: Number(e.target.value) })}/></label>
      </div>
      <div className="flex flex-wrap gap-2">
        <button className={ui.primary} disabled={!Object.keys(patch).length}>Сохранить</button>
        <button className={ui.button} type="button" onClick={close}>Отмена</button>
        {topic && <button className={ui.button} type="button" onClick={() => update({ archived: !topic.archivedAt })}>{topic.archivedAt ? 'Восстановить' : 'В архив'}</button>}
      </div>
    </fieldset>
    {save.isError && <p role="alert">{save.error.message}</p>}
  </form>
}
export function SettingsPage() {
  const blog = useV2<{ settings: Settings }>('get_blog_settings')
  const topics = useV2<{ topics: Topic[] }>('list_topics', { includeArchived: true })
  const session = useQuery({ queryKey: ['session'], queryFn: () => request<Session>('session'), refetchOnMount: 'always' })
  const access = session.data?.access
  const [edit, select] = useState<string>()
  return <div className={s.page}>
    <h1>Настройки</h1>
    <div className="col-span-full min-w-0"><Notifications/></div>
    <QueryStatus query={blog}/>
    {blog.data && <div className="grid gap-4 min-w-0">
      <Plan settings={blog.data.settings}/>
      <InboxHealthPanel timezone={blog.data.settings.timezone}/>
    </div>}
    <div className="grid gap-4 min-w-0">
      <section className={s.panel}>
        <h2>Направления</h2>
        <QueryStatus query={topics}/>
        {edit ? <TopicEditor key={edit} topic={topics.data?.topics.find(topic => topic.id === edit)} close={() => select(undefined)}/> : <>
          {topics.data?.topics.map(topic => <button key={topic.id} className={s.topic} onClick={() => select(topic.id)}>
            <i style={{ backgroundColor: topic.color ?? '#c0bdb4' }}/>{topic.name}<small>{topic.archivedAt ? 'Архив' : 'Изменить'}</small>
          </button>)}
          <button className={ui.button} onClick={() => select('new')}><Plus/>Добавить направление</button>
        </>}
      </section>
      <section className={s.panel}>
        <h2><ShieldCheck/> Доступ к блогу</h2>
        <QueryStatus query={session}/>
        <a className={ui.textButton} href="/api/docs" target="_blank" rel="noopener noreferrer">Swagger UI · REST V2 ↗</a>
        {access && <><div>Продюсер MCP · {access.producer ? 'Включён' : 'Отключён'}</div>
          <div>Прямой REST V2 · {access.rest ? 'Включён' : 'Отключён'}</div>
          <details><summary>Права ограниченных токенов</summary>
            <p>Общие для MCP и REST: {access.scopes.join(' · ')}</p>
            <p>Только продюсер MCP: {[...new Set(Object.values(inboxScopes))].join(' · ')}</p>
          </details></>}
        <p>Только владелец может менять настройки, архивировать и удалять. Отправлять и отменять поручения можно только в приложении. Основной MCP-токен не даёт права обрабатывать поручения. Для замены токена измените секреты сервиса web в Coolify и пересоздайте контейнер.</p>
      </section>
    </div>
  </div>
}
