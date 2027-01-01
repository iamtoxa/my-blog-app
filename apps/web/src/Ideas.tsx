import { ArrowRight, CalendarPlus, GripVertical, Plus } from 'lucide-react'
import type { CardSummary } from '@blog/shared'
import { bankInput, channelName, sortNames, toDate, useUI } from './model'
import { Bulb, Platform } from './Icons'
import { IdeaTabs } from './Review'
import { Details, Fact, More, QueryStatus, Toolbar, useCards, type CardPage, type PlanningProps } from './Workspace'
import s from './App.module.scss'
import w from './Workspace.module.scss'

const art = ['coffee', 'camera', 'notebook', 'plant']
function illustration(item: CardSummary, index: number) {
  if (/коф|чай|завтрак/i.test(item.title)) return 0
  if (/камер|фото|съ[её]м/i.test(item.title)) return 1
  if (/книг|план|письм/i.test(item.title)) return 2
  if (/сад|растен|цвет/i.test(item.title)) return 3
  return index % art.length
}
const sections = [
  ['active', 'Активные'], ['deferred', 'Отложенные'], ['rejected', 'Отклонённые'], ['archive', 'Архив'],
] as const

function Notes({ items, preview, topics, settings }: Pick<PlanningProps, 'topics' | 'settings'> & { items: CardSummary[]; preview?: boolean }) {
  const { selected, set } = useUI()
  return <div className={s.notes}>
    {items.map((item, index) => {
      const image = art[illustration(item, index)]
      return <article key={item.id} className={`${s.note} ${s[image]}`} draggable={!!preview}
        onDragStart={e => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-pero', item.id) }}>
        <button className={s.noteBody} onClick={() => set({ editor: { item, date: item.date } })}>
          {preview && <GripVertical/>}
          <strong>{item.title}</strong>
          <span><Platform channel={item.channel}/>{channelName[item.channel]}</span>
          <img src={`/art/${image}.svg`} alt="" draggable={false}/>
          {!preview && <>
            {item.date && <span>План: {toDate(item.date).toLocaleDateString('ru')} {item.time}</span>}
            <Fact item={item} settings={settings}/>
            <Details item={item} topics={topics} rating/>
            {item.notes && <span className={s.excerpt}>{item.notes}</span>}
          </>}
        </button>
        {!preview && !item.archivedAt && !item.date && <button className={s.schedule} onClick={() => set({ editor: { item, date: selected } })}><CalendarPlus/>Запланировать</button>}
      </article>
    })}
  </div>
}
function Blank({ canAdd }: { canAdd: boolean }) {
  const set = useUI(state => state.set)
  return <div className={s.blank}><img src="/art/notebook.svg" alt=""/><p>{canAdd ? 'Здесь пока нет идей' : 'Карточек не найдено'}</p>
    {canAdd && <button className={s.textButton} onClick={() => set({ editor: { date: null } })}><Plus/>Добавить идею</button>}
  </div>
}
export function IdeaPreview({ data, ...props }: PlanningProps & { data: CardPage }) {
  const { set, navigate } = useUI()
  return <aside className={s.preview}>
    <header><Bulb/><h2>Банк идей</h2><span className={s.count}>{data.items.length}{data.nextCursor && '+'}</span>
      <button className={s.icon} aria-label="Добавить идею" onClick={() => set({ editor: { date: null } })}><Plus/></button>
    </header>
    <Notes items={data.items} {...props} preview/>
    {!data.items.length && <Blank canAdd={!Object.keys(props.filters).length}/>}
    <button className={s.more} onClick={() => navigate('ideas')}>Все идеи <ArrowRight/></button>
  </aside>
}
export function Ideas(props: PlanningProps) {
  const { section, sort, set } = useUI()
  const query = useCards({ ...bankInput(section, props.filters), sort })
  return <section className={s.bank}>
    <IdeaTabs reviewing={false}/>
    <Toolbar topics={props.topics} heading={<h1 className="flex items-center gap-3">Банк идей
      {query.data && <span className={s.count}>{query.items.length}{query.hasNextPage && '+'}</span>}</h1>}>
      <button className={s.primary} onClick={() => set({ editor: { date: null } })}><Plus/>Новая идея</button>
    </Toolbar>
    <div className={w.strip}>
      <div className={w.tabs} role="group" aria-label="Раздел банка идей">
        {sections.map(([key, title]) => <button key={key} aria-pressed={section === key} onClick={() => { if (section !== key) set({ section: key, decision: '', status: '' }) }}>{title}</button>)}
      </div>
      <select aria-label="Сортировка" value={sort} onChange={e => set({ sort: e.target.value as typeof sort })}>
        {Object.entries(sortNames).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
      </select>
    </div>
    {section === 'archive' && <p className={w.caption}>Идеи и публикации. Чтобы восстановить запись, откройте карточку.</p>}
    <QueryStatus query={query}/>
    {query.isSuccess && !query.items.length && <Blank canAdd={section === 'active' && !Object.keys(props.filters).length}/>}
    <Notes items={query.items} {...props}/>
    <More query={query}/>
  </section>
}
