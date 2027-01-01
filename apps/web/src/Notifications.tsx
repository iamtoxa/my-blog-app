import { useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { Bell, ChevronDown, Moon, Share, Smartphone } from 'lucide-react'
import { assistantCategories, type AssistantCategory, type PushSettings } from '@blog/shared'
import { client, request } from './api'
import { useUI } from './model'
import { NotificationsDevices } from './NotificationsDevices'
import s from './Notifications.module.scss'

const path = 'v2/assistant/notification-settings'
const queryKey = ['v2', path]
const categories: Record<AssistantCategory, string> = {
  sync: 'Синхронизация', idea: 'Идеи', analysis: 'Аналитика', experiment: 'Эксперименты',
  milestone: 'Достижения', question: 'Вопросы', task: 'Задачи', warning: 'Предупреждения',
}
const stages = [
  ['started', 'Сообщать о начале работы'], ['progress', 'Промежуточные этапы'], ['completed', 'Успешный итог'],
  ['errors', 'Ошибки и предупреждения'], ['questions', 'Важные вопросы'],
] as const

type Patch = Omit<Partial<PushSettings>, 'categories'> & { categories?: Partial<PushSettings['categories']> }

function Toggle({ label, checked, change }: { label: string; checked: boolean; change: (checked: boolean) => void }) {
  return <label className={s.toggle}>{label}
    <input type="checkbox" role="switch" checked={checked} onChange={e => change(e.target.checked)}/>
  </label>
}

function QuietHours({ settings, save }: { settings: PushSettings; save: (patch: Patch) => void }) {
  const timezone = useUI(state => state.timezone)
  const [start, setStart] = useState(settings.quietStart ?? '22:00')
  const [end, setEnd] = useState(settings.quietEnd ?? '08:00')
  const enabled = settings.quietStart !== null
  const changed = start !== settings.quietStart || end !== settings.quietEnd
  return <form className={s.section} onSubmit={e => {
    e.preventDefault()
    if (start !== end) save({ quietStart: start, quietEnd: end })
  }}>
    <h3><Moon aria-hidden/>Тихие часы</h3>
    <p>{enabled ? `С ${settings.quietStart} до ${settings.quietEnd}` : 'Выключены'} · Время блога{timezone && ` (${timezone})`}</p>
    <div className={s.times}>
      <label>С<input type="time" required value={start} onChange={e => setStart(e.target.value)}/></label>
      <label>До<input type="time" required value={end} onChange={e => setEnd(e.target.value)}/></label>
    </div>
    {start === end && <p role="alert">Начало и конец должны отличаться.</p>}
    <div className={s.actions}>
      {changed && <button disabled={!start || !end || start === end}>{enabled ? 'Сохранить время' : 'Включить тихие часы'}</button>}
      {enabled && <button type="button" onClick={() => save({ quietStart: null, quietEnd: null, urgentBypass: false })}>Выключить тихие часы</button>}
    </div>
    {enabled && <Toggle label="Пропускать срочные вопросы и ошибки" checked={settings.urgentBypass} change={urgentBypass => save({ urgentBypass })}/>}
  </form>
}

function Preferences() {
  const query = useQuery({ queryKey, queryFn: () => request<{ settings: PushSettings }>(path) })
  const save = useMutation({
    networkMode: 'always',
    mutationFn: (patch: Patch) => request<{ settings: PushSettings }>(path, 'PATCH', patch),
    onSuccess: async result => {
      await client.cancelQueries({ queryKey })
      if (client.getQueryData(queryKey)) client.setQueryData(queryKey, result)
    },
    onError: () => client.invalidateQueries({ queryKey }),
  })
  const settings = query.data?.settings
  if (!settings) return query.isError
    ? <p role="alert">{query.error.message} <button onClick={() => query.refetch()}>Повторить</button></p>
    : <p role="status">{query.isPaused ? 'Настройки недоступны без сети.' : 'Загружаем настройки…'}</p>
  const patch = save.isPending ? save.variables : undefined
  const value = { ...settings, ...patch }
  return <fieldset className={s.preferences} disabled={save.isPending}>
    <div className={s.section}>
      <Toggle label="Push на всех устройствах" checked={value.enabled} change={enabled => save.mutate({ enabled })}/>
      <p>{value.enabled ? 'Получать новые события на подключённых устройствах.' : 'Отправка приостановлена для всех устройств.'} В ленте останутся все записи.</p>
    </div>
    <div className={s.section}>
      <h3>Категории</h3>
      <div className={s.categories}>{assistantCategories.map(key => <Toggle key={key} label={categories[key]}
        checked={patch?.categories?.[key] ?? settings.categories[key]} change={checked => save.mutate({ categories: { [key]: checked } })}/>)}</div>
    </div>
    <div className={s.section}>
      <h3>События в выбранных категориях</h3>
      {stages.map(([key, label]) => <Toggle key={key} label={label} checked={value[key]} change={checked => save.mutate({ [key]: checked })}/>)}
    </div>
    <div className={s.section}>
      <h3>На экране блокировки</h3>
      <Toggle label="Подробный текст" checked={value.detailed} change={detailed => save.mutate({ detailed })}/>
      <p>{value.detailed ? 'Категорию и показатели смогут увидеть другие люди.' : 'Только название приложения и краткий итог.'}</p>
      <div className={s.preview} aria-label="Пример уведомления">
        <img src="/logo.svg" alt="" width="32" height="32"/>
        <div><strong>Перо{value.detailed && ' · Синхронизация'}</strong><br/>Работа завершена{value.detailed && '. Замеров: 3'}</div>
        <small>Пример</small>
      </div>
    </div>
    <QuietHours key={`${settings.quietStart}/${settings.quietEnd}`} settings={settings} save={save.mutate}/>
    {save.isError && <p className={s.error} role="alert">{save.error.message}</p>}
  </fieldset>
}

function InstallHelp() {
  const standalone = window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone
  return <details className={s.help}>
    <summary><Smartphone aria-hidden/>{standalone ? 'Как установить на другом устройстве' : 'Как установить «Перо»'}</summary>
    <p><b>iPhone и iPad</b> · Для уведомлений нужна iOS или iPadOS 16.4 и новее. В Safari нажмите <Share aria-hidden/> «Поделиться» → «На экран Домой» → «Добавить». Откройте «Перо» с экрана «Домой», войдите и включите уведомления здесь.</p>
    <p><b>Android и компьютер</b> · В меню браузера выберите «Установить приложение» или «Добавить на главный экран», если такой пункт есть. В Safari на Mac — «Файл» → «Добавить в Dock».</p>
  </details>
}

export function Notifications() {
  const [open, setOpen] = useState(false)
  return <details className={s.panel} onToggle={e => setOpen(e.currentTarget.open)}>
    <summary><Bell aria-hidden/>Уведомления<ChevronDown aria-hidden/></summary>
    {open && <div className={s.body}>
      <InstallHelp/>
      <NotificationsDevices/>
      <Preferences/>
    </div>}
  </details>
}
