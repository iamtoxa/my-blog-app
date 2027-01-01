import { useMutation } from '@tanstack/react-query'
import { ArrowUpRight, Download, FileText } from 'lucide-react'
import type { ArtifactMeta, AssistantLink, CardSummary } from '@blog/shared'
import { pdfPath } from './AssistantFeed'
import { openExperiment } from './Experiments'
import { useUI } from './model'
import { v2 } from './v2'
import s from './Assistant.module.scss'

const sections = { calendar: 'Календарь', ideas: 'Банк идей', production: 'Производство', analytics: 'Аналитика',
  experiments: 'Эксперименты', settings: 'Настройки', assistant: 'Ассистент' } as const
const names = { item: 'Карточка', experiment: 'Эксперимент', analytics: 'Аналитика', assistant_event: 'Связанное событие',
  section: 'Раздел', artifact: 'Документ PDF', assistant_request: 'Сообщение Антона' }
const size = new Intl.NumberFormat('ru', { maximumFractionDigits: 1 })
function fileSize(bytes: number) {
  if (bytes < 1024) return `${bytes} Б`
  return bytes < 1024 * 1024 ? `${size.format(bytes / 1024)} КБ` : `${size.format(bytes / 1024 / 1024)} МБ`
}

function Pdf({ id, label, file }: { id: string; label?: string; file?: ArtifactMeta }) {
  return <div className={s.pdf}>
    <FileText aria-hidden/>
    <span>{file?.fileName ?? label ?? names.artifact}{file && <small>PDF · {fileSize(file.sizeBytes)}</small>}</span>
    <a href={pdfPath(id)} target="_blank" rel="noopener noreferrer">Просмотр<ArrowUpRight aria-hidden/></a>
    <a href={pdfPath(id, true)} download={file?.fileName ?? true}><Download aria-hidden/>Скачать</a>
  </div>
}

type Props = { links: AssistantLink[]; artifacts?: ArtifactMeta[]; openEvent: (id: string | null) => void; openRequest: (id: string) => void }
export function AssistantLinks({ links, artifacts, openEvent, openRequest }: Props) {
  const card = useMutation({ networkMode: 'always', mutationFn: (id: string) => v2<{ item: CardSummary }>('get_item_v2', { id }) })
  function follow({ kind, section, id }: AssistantLink) {
    if (kind === 'item' && id) {
      card.mutate(id, { onSuccess: ({ item }) => {
        if (item && !item.archivedAt) useUI.getState().set({ editor: { item, date: item.date } })
      } })
    } else if (kind === 'assistant_event' && id) openEvent(id)
    else if (kind === 'experiment' && id) {
      openEvent(null)
      openExperiment(id)
    } else {
      const page = kind === 'analytics' ? 'analytics' : kind === 'section' ? section : undefined
      if (!page || !Object.hasOwn(sections, page)) return
      openEvent(null)
      if (page !== 'assistant') useUI.getState().navigate(page)
    }
  }
  if (!links.length && !artifacts?.length) return null
  return <div className={s.links}>
    {links.map((link, index) => {
      const { kind, id, label, section } = link
      const sectionName = kind === 'section' && section && Object.hasOwn(sections, section) ? sections[section] : undefined
      const name = label ?? sectionName ?? names[kind]
      if (kind === 'assistant_request' && id) return <button key={index} type="button" className={s.link}
        onClick={() => openRequest(id)} aria-label="Открыть диалог" title={names.assistant_request}>Открыть диалог<ArrowUpRight aria-hidden/></button>
      if (kind === 'artifact' && id && !artifacts) return <Pdf key={index} id={id} label={label}/>
      if (kind === 'artifact' && artifacts?.some(file => file.artifactId === id)) return null
      const available = kind === 'analytics' || sectionName || (id && ['item', 'experiment', 'assistant_event'].includes(kind))
      return available ? <button key={index} type="button" className={s.link} disabled={kind === 'item' && card.isPending}
        onClick={() => follow(link)}>{name}<ArrowUpRight aria-hidden/></button>
        : <span className={s.muted} key={index}>{name} · недоступно</span>
    })}
    {artifacts?.map(file => <Pdf key={file.artifactId} id={file.artifactId} file={file}/>)}
    {card.isPending && <p role="status">Загрузка карточки…</p>}
    {card.isSuccess && card.data.item?.archivedAt && <p role="status">Карточка в архиве. Её можно найти в банке идей.</p>}
    {(card.isError || (card.isSuccess && !card.data.item)) && <p role="alert">Карточка недоступна. Возможно, она удалена или нет связи с сервером.</p>}
  </div>
}
