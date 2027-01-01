import { ArrowRight, CalendarPlus, GripVertical, Plus } from 'lucide-react'
import type { Item } from '@blog/shared'
import { channelName, useUI } from './model'
import { Bulb, Platform } from './Icons'
import s from './App.module.scss'

const art = ['coffee', 'camera', 'notebook', 'plant']
function illustration(item: Item, index: number) {
  if (/коф|чай|завтрак/i.test(item.title)) return 0
  if (/камер|фото|съ[её]м/i.test(item.title)) return 1
  if (/книг|план|письм/i.test(item.title)) return 2
  if (/сад|растен|цвет/i.test(item.title)) return 3
  return index % art.length
}

export function Ideas({ items, preview = false }: { items: Item[]; preview?: boolean }) {
  const { navigate, set } = useUI()
  return <aside className={preview ? s.preview : s.bank}>
    {preview && <header><Bulb/><h2>Банк идей</h2><span className={s.count}>{items.length}</span>
      <button className={s.icon} aria-label="Добавить идею" onClick={() => set({ editor: { date: null } })}><Plus/></button>
    </header>}
    <div className={s.notes}>
      {(preview ? items.slice(0, 4) : items).map((item, index) => {
        const i = illustration(item, index)
        return <article key={item.id} className={`${s.note} ${s[art[i]]}`} draggable={preview}
          onDragStart={e => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('application/x-pero', item.id) }}>
          <button className={s.noteBody} onClick={() => set({ editor: { item, date: null } })}>
            {preview && <GripVertical/>}
            <strong>{item.title}</strong>
            <span><Platform channel={item.channel}/>{channelName[item.channel]}</span>
            <img src={`/art/${art[i]}.svg`} alt="" draggable={false}/>
            {!preview && <p>{item.notes}</p>}
          </button>
          {!preview && <button className={s.schedule} onClick={() => set({ editor: { item, date: useUI.getState().selected } })}><CalendarPlus/>Запланировать</button>}
        </article>
      })}
    </div>
    {!items.length && <div className={s.blank}><img src="/art/notebook.svg" alt=""/><p>Здесь пока нет идей</p>
      <button className={s.textButton} onClick={() => set({ editor: { date: null } })}><Plus/>Добавить идею</button>
    </div>}
    {preview && items.length > 0 && <button className={s.more} onClick={() => navigate('ideas')}>Все идеи <ArrowRight/></button>}
  </aside>
}
