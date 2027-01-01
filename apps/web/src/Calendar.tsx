import { useState } from 'react'
import { Plus } from 'lucide-react'
import { statuses, type Item } from '@blog/shared'
import { channelName, dayLabel, monthGrid, statusName, today, useUI, weekdays } from './model'
import { Platform, State } from './Icons'
import s from './App.module.scss'

function Post({ item, row = false }: { item: Item; row?: boolean }) {
  const set = useUI(state => state.set)
  return <button className={`${row ? s.row : s.tile} ${s[item.channel]}`} title={`${channelName[item.channel]} · ${statusName[item.status]} — ${item.title}`}
    onClick={() => set({ editor: { item, date: item.date } })}>
    <span className={s.metadata}><Platform channel={item.channel}/>{item.time || 'Весь день'}<State status={item.status}/></span>
    <span className={s.title}>{item.title}</span>
  </button>
}

function Agenda({ date, items }: { date: string; items: Item[] }) {
  const set = useUI(state => state.set)
  return <section className={s.agenda}>
    <div className="flex items-center justify-between gap-2">
      <h3>{dayLabel(date)}</h3>
      <button className={s.icon} aria-label={`Добавить на ${dayLabel(date)}`} onClick={() => set({ editor: { date } })}><Plus/></button>
    </div>
    {items.map(item => <Post key={item.id} item={item} row/>)}
    {!items.length && <p className={s.hint}>Нет публикаций на этот день</p>}
  </section>
}

export function Calendar({ posts, ideas }: { posts: Item[]; ideas: Item[] }) {
  const { list, selected, set } = useUI()
  const [over, setOver] = useState('')
  const month = selected.slice(0, 7)
  const current = today()
  const dates = monthGrid(selected)
  const byDay = new Map<string, Item[]>()
  for (const post of posts) {
    if (!post.date) continue
    if (!byDay.has(post.date)) byDay.set(post.date, [])
    byDay.get(post.date)!.push(post)
  }
  for (const items of byDay.values()) items.sort((a, b) => (a.time || '').localeCompare(b.time || ''))
  if (list) {
    const days = dates.filter(date => date.startsWith(month) && byDay.has(date))
    return <div className={s.list}>
      {days.map(date => <Agenda key={date} date={date} items={byDay.get(date)!}/>)}
      {!days.length && <p className={s.hint}>В этом месяце нет публикаций</p>}
    </div>
  }
  return <div className="min-w-0">
    <div className={s.grid}>
      {weekdays.map(name => <div key={name} className={s.weekday}>{name}</div>)}
      {dates.map(date => {
        const items = byDay.get(date) ?? []
        const label = dayLabel(date)
        return <div key={date} className={[s.cell, !date.startsWith(month) && s.outside, date === current && s.today, date === selected && s.selected, date === over && s.over].filter(Boolean).join(' ')}
          onDragOver={e => { if (e.dataTransfer.types.includes('application/x-pero')) { e.preventDefault(); setOver(date) } }}
          onDragLeave={e => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver('') }}
          onDrop={e => {
            e.preventDefault(); setOver('')
            const item = ideas.find(i => i.id === e.dataTransfer.getData('application/x-pero'))
            if (item) set({ editor: { item, date } })
          }}>
          <button className={s.day} aria-label={`${label}, публикаций: ${items.length}`} aria-current={date === current ? 'date' : undefined}
            onClick={() => window.matchMedia('(min-width: 860px)').matches ? set({ editor: { date } }) : set({ selected: date })}>
            <span>{Number(date.slice(-2))}</span><Plus/>
            <span className={s.dots}>{items.slice(0, 3).map(item => <i key={item.id} className={s[item.channel]}/>)}</span>
          </button>
          {items.map(item => <Post key={item.id} item={item}/>)}
        </div>
      })}
    </div>
    <div className={s.mobile}><Agenda date={selected} items={byDay.get(selected) ?? []}/></div>
    <div className={s.legend}>{statuses.map(st => <span key={st}><State status={st}/>{statusName[st]}</span>)}</div>
  </div>
}
