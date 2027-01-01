import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarDays, ChartNoAxesCombined, ChevronDown, Columns3, FlaskConical, Lightbulb, LogOut, Search, Settings2, X } from 'lucide-react'
import type { Settings, Topic } from '@blog/shared'
import { request, useSessionAction, type Session } from './api'
import { useV2 } from './v2'
import { criteria, localDay, today, useUI } from './model'
import { Calendar } from './Calendar'
import { Ideas } from './Ideas'
import { Production } from './Production'
import { Editor } from './Editor'
import { Analytics } from './Analytics'
import { Experiments } from './Experiments'
import { SettingsPage } from './SettingsPage'
import { QueryStatus } from './Workspace'
import s from './App.module.scss'

function Logo() {
  return <span className={s.logo}><img src="/logo.svg" alt=""/>Перо</span>
}
function Login() {
  const login = useSessionAction()
  useEffect(() => { useUI.setState(useUI.getInitialState(), true) }, [])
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

const navigation = [
  ['calendar', 'Календарь', CalendarDays], ['ideas', 'Банк идей', Lightbulb], ['production', 'Производство', Columns3],
  ['analytics', 'Аналитика', ChartNoAxesCombined], ['experiments', 'Эксперименты', FlaskConical], ['settings', 'Настройки', Settings2],
] as const

function Header({ locked, name, searchable }: { locked: boolean; name?: string; searchable: boolean }) {
  const { page, navigate, search, set } = useUI()
  const logout = useSessionAction()
  const [open, toggle] = useState(false)
  const ref = useRef<HTMLDivElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    if (!open) return
    const outside = (e: PointerEvent) => { if (!ref.current?.contains(e.target as Node)) toggle(false) }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [open])
  return <header className={s.top}>
    <div className={`${s.wrap} ${s.bar}`}>
      <button aria-label="Перо — на сегодня" onClick={() => set({ page: 'calendar', selected: today() })}><Logo/></button>
      <nav aria-label="Разделы блога">
        {navigation.map(([id, label, Icon]) => <button key={id} aria-current={page === id ? 'page' : undefined}
          aria-pressed={page === id} onClick={() => navigate(id)}><Icon aria-hidden/>{label}</button>)}
      </nav>
      {searchable && <div className={s.search}><Search aria-hidden/><input type="search" maxLength={500} placeholder="Поиск" aria-label="Поиск по тексту" value={search} onChange={e => set({ search: e.target.value })}/>
        {search && <button aria-label="Очистить поиск" onClick={() => set({ search: '' })}><X/></button>}
      </div>}
      <div className={s.profile} ref={ref} onBlur={e => { if (!e.currentTarget.contains(e.relatedTarget)) toggle(false) }}
        onKeyDown={e => { if (e.key === 'Escape') { toggle(false); trigger.current?.focus() } }}>
        <button ref={trigger} className={s.avatar} aria-label="Профиль" aria-expanded={open} onClick={() => toggle(!open)}><img alt="" src="/art/avatar.svg"/><ChevronDown/></button>
        {open && <div className={s.popup}><b>{name ?? 'Мой блог'}</b>
          {locked ? <button className={s.textButton} disabled={logout.isPending} onClick={() => logout.mutate(undefined)}><LogOut/>Выйти</button> : <p>Локальный режим</p>}
          {logout.isError && <p role="alert">{logout.error.message}</p>}
        </div>}
      </div>
    </div>
  </header>
}

function Planning({ settings }: { settings: Settings }) {
  const state = useUI()
  const topics = useV2<{ topics: Topic[] }>('list_topics', { includeArchived: true })
  const [search, setSearch] = useState(state.search)
  useEffect(() => {
    const timer = window.setTimeout(() => setSearch(state.search), 220)
    return () => window.clearTimeout(timer)
  }, [state.search])
  const props = { settings, topics: topics.data?.topics ?? [], filters: criteria({ ...state, search: state.search ? search : '' }) }
  return <>
    <QueryStatus query={topics} loading="Загрузка направлений…"/>
    {state.page === 'calendar' ? <Calendar {...props}/> : state.page === 'ideas' ? <Ideas {...props}/> : <Production {...props}/>}
  </>
}
function Workspace({ locked }: { locked: boolean }) {
  const { page, editor, set, timezone } = useUI()
  const query = useV2<{ settings: Settings }>('get_blog_settings')
  const settings = query.data?.settings
  const planning = page === 'calendar' || page === 'ideas' || page === 'production'
  useEffect(() => {
    if (!settings || settings.timezone === timezone) return
    const selected = useUI.getState().selected
    set({ timezone: settings.timezone, selected: selected === today() ? localDay(new Date(), settings.timezone) : selected })
  }, [settings, timezone, set])
  return <>
    <Header locked={locked} name={settings?.name} searchable={planning}/>
    <main className={s.wrap}>
      {planning && <><QueryStatus query={query}/>{settings && <Planning key={page} settings={settings}/>}</>}
      {page === 'analytics' && <Analytics/>}
      {page === 'experiments' && <Experiments/>}
      {page === 'settings' && <SettingsPage/>}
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
