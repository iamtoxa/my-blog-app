import { useState, type DragEvent } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarRange, ChevronLeft, ChevronRight, LayoutGrid, List, Plus } from 'lucide-react'
import { statuses, type CardSummary } from '@blog/shared'
import { bankInput, channelName, dayLabel, monthGrid, months, shiftDay, shiftMonth, shortDate, statusName, today, toDate, useUI, weekdays, weekGrid, type Criteria } from './model'
import { Platform, State } from './Icons'
import { IdeaPreview } from './Ideas'
import { Details, Fact, More, QueryStatus, Toolbar, useCards, type CardPage, type PlanningProps } from './Workspace'
import { useV2, v2 } from './v2'
import s from './App.module.scss'
import w from './Workspace.module.scss'

// A calendar needs every card in the visible range, not just the first page.
function useRange(dates: string[], filters: Criteria, enabled = true) {
  const input = { ...filters, kind: 'publication', dateFrom: dates[0], dateTo: dates.at(-1), sort: 'date_asc', limit: 100 }
  return useQuery({
    queryKey: ['v2', 'calendar', input], enabled, refetchInterval: 30000,
    queryFn: async ({ signal }) => {
      const items: CardSummary[] = []
      let cursor: string | null = null
      do {
        signal.throwIfAborted()
        const page: CardPage = await v2('list_items_v2', { ...input, cursor })
        items.push(...page.items)
        cursor = page.nextCursor
      } while (cursor)
      return items
    },
  })
}
function Results({ filters }: { filters: Criteria }) {
  const set = useUI(state => state.set)
  const query = useCards({ ...filters, kind: 'all', sort: 'updated_desc' }, 12)
  return <section className={s.results}>
    <h3>Результаты поиска · все даты и идеи</h3>
    <QueryStatus query={query}/>
    {query.isSuccess && !query.items.length && <p className={s.hint}>Ничего не найдено</p>}
    {query.items.map(item => <button key={item.id} onClick={() => set({ editor: { item, date: item.date } })}>
      <Platform channel={item.channel}/>{item.title}<small>{item.date ? toDate(item.date).toLocaleDateString('ru') : 'Идея'}</small>
    </button>)}
    <More query={query}/>
  </section>
}
function Post({ item, row = false, settings, topics }: PlanningProps & { item: CardSummary; row?: boolean }) {
  const set = useUI(state => state.set)
  const draggable = item.status !== 'published'
  return <button className={`${row ? s.row : s.tile} ${s[item.channel]}`} title={`${channelName[item.channel]} · ${statusName[item.status]} — ${item.title}`}
    draggable={draggable} onDragStart={e => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-pero', item.id) }}
    onClick={() => set({ editor: { item, date: item.date } })}>
    <span className={s.metadata}>
      <Platform channel={item.channel}/>
      <span><span className={row ? undefined : 'sr-only'}>План: </span>{item.time || 'без времени'}</span>
      <State status={item.status}/>
    </span>
    <span className={w.postBody}><span className={s.title}>{item.title}</span>
      <Fact item={item} settings={settings}/>
      <Details item={item} topics={topics} compact={!row}/>
    </span>
  </button>
}
function Period() {
  const { selected, week, set } = useUI()
  const date = toDate(selected)
  const days = weekGrid(selected)
  const move = (delta: number) => set({ selected: week ? shiftDay(selected, 7 * delta) : shiftMonth(selected, delta) })
  return <div className={s.month}>
    <h1 aria-live="polite">{week ? `${shortDate(days[0])} – ${shortDate(days[6])}` : months[date.getMonth()]} {date.getFullYear()}</h1>
    <div className={s.arrows}>
      <button className={s.icon} aria-label={week ? 'Предыдущая неделя' : 'Предыдущий месяц'} onClick={() => move(-1)}><ChevronLeft/></button>
      <button className={s.icon} aria-label={week ? 'Следующая неделя' : 'Следующий месяц'} onClick={() => move(1)}><ChevronRight/></button>
    </div>
    <button className={s.button} onClick={() => set({ selected: today() })}>Сегодня</button>
  </div>
}
export function Calendar(props: PlanningProps) {
  const { settings, topics, filters } = props
  const { list, week, selected, set } = useUI()
  const [over, setOver] = useState('')
  const month = selected.slice(0, 7)
  const current = today()
  const days = weekGrid(selected)
  const dates = week ? days : monthGrid(selected)
  const posts = useRange(dates, filters)
  const filtered = !!Object.keys(filters).length
  const unfiltered = useRange(days, {}, filtered)
  const plan = filtered ? unfiltered : posts
  const count = plan.data?.filter(p => p.date && p.date >= days[0] && p.date <= days[6]).length
  const preview = useV2<CardPage>('list_items_v2', { ...bankInput('active', filters), limit: 4, sort: 'created_desc' })
  const byDay = new Map<string, CardSummary[]>()
  for (const post of posts.data ?? []) {
    if (!post.date) continue
    if (!byDay.has(post.date)) byDay.set(post.date, [])
    byDay.get(post.date)!.push(post)
  }
  const rest = (date: string) => settings.restWeekdays.includes(toDate(date).getDay() || 7)
  const visible = week ? days : dates.filter(date => date.startsWith(month) && byDay.has(date))
  function dropZone(date: string) {
    return {
      onDragOver(e: DragEvent) {
        if (e.dataTransfer.types.includes('application/x-pero')) { e.preventDefault(); setOver(date) }
      },
      onDragLeave(e: DragEvent) { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver('') },
      onDrop(e: DragEvent) {
        e.preventDefault(); setOver('')
        const id = e.dataTransfer.getData('application/x-pero')
        const item = preview.data?.items.find(i => i.id === id) ?? posts.data?.find(i => i.id === id)
        if (item && item.status !== 'published' && item.date !== date) set({ editor: { item, date } })
      },
    }
  }
  function agenda(date: string) {
    const items = byDay.get(date) ?? []
    return <section key={date} {...dropZone(date)} className={`${s.agenda} ${over === date ? s.over : ''}`}>
      <div className="flex items-center justify-between gap-2">
        <h3>{dayLabel(date)}{rest(date) && <span className={w.restLabel}>День отдыха</span>}</h3>
        <button className={s.icon} aria-label={`Добавить на ${dayLabel(date)}`} onClick={() => set({ editor: { date } })}><Plus/></button>
      </div>
      {items.map(item => <Post key={item.id} item={item} row {...props}/>)}
      {!items.length && <p className={s.hint}>Нет публикаций на этот день</p>}
    </section>
  }
  return <>
    <Toolbar topics={topics} heading={<Period/>}>
      <div className={s.switch} role="group" aria-label="Вид календаря">
        <button aria-label="Месяц" title="Месяц" aria-pressed={!list && !week} onClick={() => set({ list: false, week: false })}><LayoutGrid/></button>
        <button aria-label="Неделя" title="Неделя" aria-pressed={week} onClick={() => set({ list: false, week: true })}><CalendarRange/></button>
        <button aria-label="Список" title="Список" aria-pressed={list} onClick={() => set({ list: true, week: false })}><List/></button>
      </div>
      <button className={s.primary} onClick={() => set({ editor: { date: selected } })}><Plus/>Публикация</button>
    </Toolbar>
    {filters.search && <Results filters={filters}/>}
    <div className={w.plan}>
      <span>{shortDate(days[0])} – {shortDate(days[6])}</span>
      <strong data-over={count !== undefined && count > settings.weeklyTarget}>Цель недели: {count ?? '—'} / {settings.weeklyTarget}
        {count !== undefined && count > settings.weeklyTarget && ' · превышена'}</strong>
      <span>{settings.timezone}</span>
      {settings.restWeekdays.length > 0 && <span className={w.restLabel}>Отдых: {settings.restWeekdays.map(d => weekdays[d - 1]).join(', ')}</span>}
    </div>
    {filtered && <QueryStatus query={unfiltered} loading="Загрузка плана недели…"/>}
    <div className={s.workspace}>
      <div className="min-w-0">
        <QueryStatus query={posts}/>
        {posts.data && (list || week ? <div className={s.list}>
          {visible.map(agenda)}
          {!visible.length && <p className={s.hint}>В этом месяце нет публикаций</p>}
        </div> : <>
          <div className={s.grid}>
            {weekdays.map(name => <div key={name} className={s.weekday}>{name}</div>)}
            {dates.map(date => {
              const items = byDay.get(date) ?? []
              const label = `${dayLabel(date)}${rest(date) ? ', день отдыха' : ''}, публикаций: ${items.length}`
              return <div key={date} {...dropZone(date)} className={[s.cell, rest(date) && w.rest, !date.startsWith(month) && s.outside,
                date === current && s.today, date === selected && s.selected, date === over && s.over].filter(Boolean).join(' ')}>
                <button className={s.day} aria-label={label} title={label} aria-current={date === current ? 'date' : undefined} aria-pressed={date === selected}
                  onClick={() => set({ selected: date, ...(window.matchMedia('(min-width: 860px)').matches && { editor: { date } }) })}>
                  <span>{Number(date.slice(-2))}</span><Plus/>
                  <span className={s.dots}>{items.slice(0, 3).map(item => <i key={item.id} className={s[item.channel]}/>)}</span>
                </button>
                {items.map(item => <Post key={item.id} item={item} {...props}/>)}
              </div>
            })}
          </div>
          <div className={s.mobile}>{agenda(selected)}</div>
          {!visible.length && <p className={s.hint}>В этом месяце нет публикаций</p>}
          <div className={s.legend}>{statuses.map(st => <span key={st}><State status={st}/>{statusName[st]}</span>)}</div>
        </>)}
      </div>
      <QueryStatus query={preview} loading="Загрузка идей…"/>
      {preview.data && <IdeaPreview data={preview.data} {...props}/>}
    </div>
  </>
}
