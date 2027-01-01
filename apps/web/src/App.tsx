import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, ChevronDown, ChevronLeft, ChevronRight, LayoutGrid, Lightbulb, List, LogOut, Plus, Search, SlidersHorizontal, X } from 'lucide-react'
import { channels, statuses, type Item } from '@blog/shared'
import { request, useSessionAction, type Session } from './api'
import { channelName, clearFilters, months, shiftMonth, statusName, toDate, today, useUI } from './model'
import { Calendar } from './Calendar'
import { Ideas } from './Ideas'
import { Editor } from './Editor'
import { Platform } from './Icons'
import s from './App.module.scss'

function Logo() {
  return <span className={s.logo}><img src="/logo.svg" alt=""/>Перо</span>
}
function Login() {
  const login = useSessionAction()
  return <main className="grid min-h-dvh place-items-center p-5">
    <form className={`${s.login} flex flex-col gap-5`} onSubmit={e => {
      e.preventDefault()
      login.mutate(String(new FormData(e.currentTarget).get('password')))
    }}>
      <Logo/><h1>Вход в блог</h1>
      <label>Пароль<input required autoFocus name="password" type="password" autoComplete="current-password"/></label>
      {login.isError && <p role="alert">{login.error.message}</p>}
      <button disabled={login.isPending} className={s.primary}>Войти</button>
    </form>
  </main>
}

function usePopup() {
  const [open, toggle] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) toggle(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') toggle(false) }
    document.addEventListener('pointerdown', outside)
    document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', outside); document.removeEventListener('keydown', esc) }
  }, [open])
  return { ref, open, toggle }
}
function Header({ locked }: { locked: boolean }) {
  const { page, navigate, search, set } = useUI()
  const logout = useSessionAction()
  const profile = usePopup()
  return <header className={s.top}>
    <div className={`${s.wrap} ${s.bar}`}>
      <button aria-label="Перо — на сегодня" onClick={() => { navigate('calendar'); set({ selected: today() }) }}><Logo/></button>
      <nav>
        <button aria-pressed={page === 'calendar'} onClick={() => navigate('calendar')}><CalendarDays/>Календарь</button>
        <button aria-pressed={page === 'ideas'} onClick={() => navigate('ideas')}><Lightbulb/>Банк идей</button>
      </nav>
      <label className={s.search}><Search/><input placeholder="Поиск" aria-label="Поиск по тексту" value={search} onChange={e => set({ search: e.target.value })}/>
        {search && <button aria-label="Очистить поиск" onClick={() => set({ search: '' })}><X/></button>}
      </label>
      <div className="relative" ref={profile.ref}>
        <button className={s.avatar} aria-label="Профиль" aria-expanded={profile.open} onClick={() => profile.toggle(!profile.open)}><img alt="" src="/art/avatar.svg"/><ChevronDown/></button>
        {profile.open && <div className={s.popup}><b>Мой блог</b>
          {locked ? <button className={s.textButton} onClick={() => logout.mutate(undefined)}><LogOut/>Выйти</button> : <p>Локальный режим</p>}
          {logout.isError && <p role="alert">{logout.error.message}</p>}
        </div>}
      </div>
    </div>
  </header>
}
function Filters() {
  const { channel, status, set, page } = useUI()
  const { ref, open, toggle } = usePopup()
  const active = Number(!!channel) + Number(!!status)
  return <div className={`relative ${s.filters}`} ref={ref}>
    <button aria-expanded={open} className={s.button} onClick={() => toggle(!open)}><SlidersHorizontal/>Фильтры{active > 0 && ` · ${active}`}</button>
    {open && <div className={s.popup}>
      <b>Площадка</b>
      {channels.map(c => <button key={c} aria-pressed={c === channel} onClick={() => set({ channel: channel === c ? '' : c })}><Platform channel={c}/>{channelName[c]}</button>)}
      {page === 'calendar' && <><b>Статус</b>{statuses.map(st => <button key={st} aria-pressed={st === status} onClick={() => set({ status: status === st ? '' : st })}>{statusName[st]}</button>)}</>}
      <button className={s.textButton} onClick={() => { set(clearFilters); toggle(false) }}>Сбросить фильтры</button>
    </div>}
  </div>
}
function Toolbar({ count }: { count: number }) {
  const { page, selected, set, list } = useUI()
  const calendar = page === 'calendar'
  const date = toDate(selected)
  return <div className={s.toolbar}>
    {calendar ? <div className={s.month}>
      <h1>{months[date.getMonth()]} {date.getFullYear()}</h1>
      <div className={s.arrows}>
        <button className={s.icon} aria-label="Предыдущий месяц" onClick={() => set({ selected: shiftMonth(selected, -1) })}><ChevronLeft/></button>
        <button className={s.icon} aria-label="Следующий месяц" onClick={() => set({ selected: shiftMonth(selected, 1) })}><ChevronRight/></button>
      </div>
      <button className={s.button} onClick={() => set({ selected: today() })}>Сегодня</button>
    </div> : <h1 className="flex items-center gap-3">Банк идей <span className={s.count}>{count}</span></h1>}
    <div className={s.actions}>
      <Filters/>
      {calendar && <div className={s.switch}>
        <button aria-label="Месяц" aria-pressed={!list} onClick={() => set({ list: false })}><LayoutGrid/></button>
        <button aria-label="Список" aria-pressed={list} onClick={() => set({ list: true })}><List/></button>
      </div>}
      <button className={s.primary} onClick={() => set({ editor: { date: calendar ? selected : null } })}><Plus/>{calendar ? 'Публикация' : 'Новая идея'}</button>
    </div>
  </div>
}
function Workspace({ locked }: { locked: boolean }) {
  const { page, search, channel, status, editor, set } = useUI()
  const query = useQuery({ queryKey: ['items'], queryFn: () => request<Item[]>('items'), refetchInterval: 30000 })
  const matches = (query.data ?? []).filter(i => (!channel || i.channel === channel) && `${i.title} ${i.notes}`.toLowerCase().includes(search.trim().toLowerCase()))
  const ideas = matches.filter(i => !i.date)
  const posts = matches.filter(i => i.date && (!status || i.status === status))
  return <>
    <Header locked={locked}/>
    <main className={s.wrap}>
      <Toolbar count={ideas.length}/>
      {query.isError && <p role="alert">{query.error.message} <button onClick={() => query.refetch()}>Повторить</button></p>}
      {query.isPending ? <p className={s.hint}>Загрузка…</p> : page === 'calendar' ? <>
        {search.trim() && <section className={s.results}>
          <h3>Результаты поиска · {posts.length + ideas.length}</h3>
          {[...posts, ...ideas].map(item => <button key={item.id} onClick={() => set({ editor: { item, date: item.date } })}><Platform channel={item.channel}/>{item.title}<small>{item.date ? toDate(item.date).toLocaleDateString('ru') : 'Идея'}</small></button>)}
        </section>}
        <div className={s.workspace}><Calendar posts={posts} ideas={ideas}/><Ideas items={ideas} preview/></div>
      </> : <Ideas items={ideas}/>}
    </main>
    {editor && <Editor entry={editor}/>}
  </>
}
export function App() {
  const session = useQuery({ queryKey: ['session'], queryFn: () => request<Session>('session') })
  if (session.isPending) return <div className="grid min-h-dvh place-items-center"><Logo/></div>
  if (session.isError) return <button className={s.button} onClick={() => session.refetch()}>Нет связи. Повторить</button>
  return session.data.authenticated ? <Workspace locked={session.data.protected}/> : <Login/>
}
