import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { BellRing, Pencil, Send } from 'lucide-react'
import type { PushDevice } from '@blog/shared'
import { client, request } from './api'
import { deviceId, pushStatus, rememberDevice, subscribe, unsubscribe } from './pwa'
import s from './Notifications.module.scss'

const path = 'v2/assistant/push/'
const subscriptions = path + 'subscriptions'
const queryKey = ['v2', path]
type Config = { enabled: boolean; publicKey: string | null }
type Result = { device: PushDevice }
const messages = {
  insecure: 'Для уведомлений откройте «Перо» по HTTPS.',
  unsupported: 'Браузер не поддерживает push. На iPhone откройте приложение с экрана «Домой» (iOS 16.4 или новее).',
  unavailable: 'Не удалось проверить подписку. Проверьте соединение и настройки браузера.',
  denied: 'Уведомления запрещены. Разрешите их для «Перо» в настройках браузера или системы и вернитесь сюда.',
  prompt: 'При включении браузер запросит разрешение.',
  ready: 'Разрешение получено. Подключите устройство, чтобы получать уведомления.',
  subscribed: 'Подтвердите подключение этого браузера к блогу.',
}

function Device({ device, current, canTest, run }: {
  device: PushDevice; current: boolean; canTest: boolean; run: (task: () => Promise<string>) => void
}) {
  const [editing, edit] = useState(false)
  const [label, setLabel] = useState(device.label)
  const url = `${subscriptions}/${encodeURIComponent(device.id)}`
  return <div className={s.device}>
    <div className={s.name}>
      <strong>{device.label}</strong>
      {current && <small>Это устройство</small>}
      {device.active && !editing && <button type="button" aria-label={`Переименовать: ${device.label}`} onClick={() => { setLabel(device.label); edit(true) }}><Pencil aria-hidden/></button>}
    </div>
    {editing && <form className={s.actions} onSubmit={e => {
      e.preventDefault()
      run(async () => {
        await request<Result>(url, 'PATCH', { label: label.trim() })
        edit(false)
        return 'Название изменено.'
      })
    }}>
      <input aria-label="Новое название" required maxLength={80} value={label} onChange={e => setLabel(e.target.value)}/>
      <button disabled={!label.trim()}>Сохранить</button><button type="button" onClick={() => edit(false)}>Отмена</button>
    </form>}
    {!device.active ? <p>Отключено</p> : <>
      {device.lastAcceptedAt && <p>Push-сервис принял отправку: {new Date(device.lastAcceptedAt).toLocaleString('ru', { dateStyle: 'short', timeStyle: 'short' })}</p>}
      <div className={s.actions}>
        {canTest && <button type="button" onClick={() => run(async () => {
          await request<{ queued: true }>(path + 'test', 'POST', { id: device.id })
          return `Тест для «${device.label}» в очереди. Доставка не подтверждена.`
        })}><Send aria-hidden/>Отправить тест</button>}
        <button type="button" onClick={() => run(async () => {
          await request<Result>(url, 'DELETE')
          if (current) {
            rememberDevice(null)
            try { await unsubscribe() } catch { return 'Отправка отключена на сервере. Проверьте подписку в браузере.' }
          }
          return `Уведомления для «${device.label}» отключены.`
        })}>{current ? 'Отключить на этом устройстве' : 'Отключить'}</button>
      </div>
    </>}
  </div>
}

export function NotificationsDevices() {
  const config = useQuery({ queryKey: [...queryKey, 'config'], queryFn: () => request<Config>(path + 'config'), gcTime: 0 })
  const list = useQuery({ queryKey: [...queryKey, 'devices'], queryFn: () => request<{ devices: PushDevice[] }>(subscriptions) })
  const browser = useQuery({ queryKey: [...queryKey, 'browser'], queryFn: pushStatus, networkMode: 'always', gcTime: 0 })
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState<{ error?: boolean; text: string }>()
  const [label, setLabel] = useState('')
  const id = deviceId()
  const devices = list.data?.devices ?? []
  const current = devices.find(device => device.id === id)
  const status = browser.data
  const connected = current?.active && status === 'subscribed'
  const publicKey = config.data?.enabled && config.data.publicKey
  const problem = config.error || list.error || browser.error
  const canEnable = publicKey && list.data && !connected && (status === 'ready' || status === 'prompt' || status === 'subscribed')
  const refresh = () => client.invalidateQueries({ queryKey })

  async function run(task: () => Promise<string>) {
    setBusy(true)
    setNotice(undefined)
    try {
      setNotice({ text: await task() })
    } catch (error) {
      setNotice({ error: true, text: error instanceof Error && !(error instanceof DOMException)
        ? error.message : 'Не удалось подключить устройство. Проверьте разрешение и соединение.' })
    } finally {
      await refresh()
      setBusy(false)
    }
  }

  return <fieldset className={s.section} disabled={busy}>
    <h3>Устройства</h3>
    {problem || status === 'unavailable' ? <p role="alert">{problem?.message ?? messages.unavailable} <button onClick={refresh}>Повторить</button></p>
      : config.isPaused || list.isPaused ? <p>Для управления устройствами нужен интернет.</p>
      : !status || !list.data || !config.data ? <p role="status">Проверяем подписку…</p>
      : <>
        {!publicKey && <p>Отправка push на сервере не настроена. Лента по-прежнему доступна.</p>}
        {(publicKey || status === 'denied' || status === 'unsupported' || status === 'insecure') &&
          <p>{connected ? 'Это устройство подключено.' : messages[status]}</p>}
        {canEnable && <form className={s.connect} onSubmit={e => {
          e.preventDefault()
          run(async () => {
            const subscription = await subscribe(publicKey)
            const { device } = await request<Result>(subscriptions, 'POST', { ...subscription, label: label.trim() || current?.label || 'Моё устройство' })
            rememberDevice(device.id)
            setLabel('')
            return 'Устройство подключено.'
          })
        }}>
          <label>Название устройства<input maxLength={80} placeholder={current?.label || 'Например, мой iPhone'} value={label} onChange={e => setLabel(e.target.value)}/></label>
          <button className={s.primary}><BellRing aria-hidden/>Включить уведомления</button>
        </form>}
      </>}
    {devices.map(device => <Device key={device.id} device={device} current={device.id === id} run={run}
      canTest={!!publicKey && (device.id !== id || !!connected)}/>)}
    {busy ? <p role="status">Обновляем устройства…</p> : notice && <p role={notice.error ? 'alert' : 'status'}>{notice.text}</p>}
  </fieldset>
}
