import { ArrowLeft, ArrowRight, ChevronLeft, ChevronRight, Plus } from 'lucide-react'
import type { CardSummary, Stage } from '@blog/shared'
import { boardStages, productionPeriod, shiftDay, shortDate, stageSteps, statusName, today, toDate, useUI, weekGrid } from './model'
import { stageName } from './labels'
import { Platform } from './Icons'
import { useCommand } from './v2'
import { Details, Fact, More, QueryStatus, Toolbar, useCards, type PlanningProps } from './Workspace'
import s from './App.module.scss'
import w from './Workspace.module.scss'

const label = (stage: Stage | null) => stage ? stageName[stage] : 'Не определено'
const scopes = [['all', 'Все сроки'], ['week', 'Неделя'], ['range', 'Период'], ['undated', 'Без даты']] as const

export function Production({ settings, topics, filters }: PlanningProps) {
  const { set, scope, selected, dateFrom, dateTo } = useUI()
  const days = weekGrid(selected)
  const period = productionPeriod({ scope, dateFrom, dateTo }, selected)
  const query = useCards({ ...filters, ...period, sort: 'date_asc' }, 100)
  const command = useCommand<{ item: CardSummary }>()
  function change(item: CardSummary, stage: Stage | null) {
    if (item.status === 'published' || stage === 'published' || command.isPending) return
    command.mutate({ name: 'set_production_stage', input: { id: item.id, expectedRevision: item.revision, stage } }, {
      onError: () => { void query.refetch() },
    })
  }
  const columns = filters.productionStage ? [filters.productionStage] : boardStages
  return <section className={w.production}>
    <Toolbar topics={topics} heading={<h1>Производство</h1>}>
      <button className={s.primary} onClick={() => set({ editor: { date: null } })}><Plus/>Новая идея</button>
    </Toolbar>
    <div className={w.strip}>
      <div className={w.tabs} role="group" aria-label="Срок публикации">
        {scopes.map(([key, title]) => <button key={key} aria-pressed={scope === key} onClick={() => set({
          scope: key, dateFrom: dateFrom || days[0], dateTo: dateTo || days[6],
        })}>{title}</button>)}
      </div>
      {scope === 'range' && <div className={w.range}>
        <label>С<input type="date" min="0001-01-01" max={dateTo} value={dateFrom} onChange={e => {
          if (e.target.value && e.target.validity.valid) set({ dateFrom: e.target.value })
        }}/></label>
        <label>По<input type="date" min={dateFrom} max="9999-12-31" value={dateTo} onChange={e => {
          if (e.target.value && e.target.validity.valid) set({ dateTo: e.target.value })
        }}/></label>
      </div>}
      {scope === 'week' && <div className={s.arrows}>
        <button className={s.icon} aria-label="Предыдущая неделя" onClick={() => set({ selected: shiftDay(selected, -7) })}><ChevronLeft/></button>
        <strong>{shortDate(days[0])} – {shortDate(days[6])}</strong>
        <button className={s.icon} aria-label="Следующая неделя" onClick={() => set({ selected: shiftDay(selected, 7) })}><ChevronRight/></button>
        <button className={s.button} onClick={() => set({ selected: today() })}>Сегодня</button>
      </div>}
    </div>
    <QueryStatus query={query}/>
    {command.isError && <p role="alert">{command.error.message} Сверьте стадию с обновлённой доской и повторите действие.</p>}
    <p className={w.caption} role="status">{command.isPending ? 'Сохраняем стадию…' : command.data
      ? `${command.data.item.title} · ${label(command.data.item.productionStage)}`
      : 'Сначала ближайшие даты. Публикацию можно подтвердить только в карточке.'}</p>
    {query.isSuccess && !query.items.length && <p className={s.hint}>Карточек не найдено</p>}
    {query.hasNextPage && <p className={w.caption}>Показаны первые {query.items.length} карточек. Остальные можно загрузить ниже.</p>}
    {query.items.length > 0 && <div className={w.board}>
      {columns.map(stage => {
        const items = query.items.filter(item => item.productionStage === stage)
        const { previous, next } = stageSteps(stage)
        return <section className={w.lane} key={stage ?? 'unset'} data-stage={stage}>
          <h2>{label(stage)} <span className={s.count}>{items.length}</span></h2>
          {items.map(item => {
            const open = () => set({ editor: { item, date: item.date } })
            return <article className={w.card} key={item.id} aria-label={item.title}>
              <button className={w.open} onClick={open}>
                <span className={w.deadline}><Platform channel={item.channel}/>
                  {item.date ? <time dateTime={item.date}>{toDate(item.date).toLocaleDateString('ru')} {item.time}</time> : 'Без даты'}
                </span>
                <strong className={s.title}>{item.title}</strong>
                {item.date && <span>{statusName[item.status]}</span>}
                <Fact item={item} settings={settings}/>
                <Details item={item} topics={topics}/>
              </button>
              {item.status !== 'published' && stage !== 'published' && <div className={w.steps}>
                {previous !== undefined && <button aria-label="Предыдущий этап" title={`Назад: ${label(previous)}`}
                  disabled={command.isPending} onClick={() => change(item, previous)}><ArrowLeft/></button>}
                {next !== undefined ? <button aria-label="Следующий этап" title={`Далее: ${label(next)}`}
                  disabled={command.isPending} onClick={() => change(item, next)}>{label(next)}<ArrowRight/></button>
                  : <button onClick={open}>{item.date ? 'Публикация' : 'Открыть'}</button>}
              </div>}
            </article>
          })}
        </section>
      })}
    </div>}
    <More query={query}/>
  </section>
}
