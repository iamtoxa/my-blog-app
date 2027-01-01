import { CircleCheck, CircleDashed, Clock3 } from 'lucide-react'
import type { Channel, Status } from '@blog/shared'
import { channelName, statusName } from './model'

const icons = {
  telegram: <><circle cx="12" cy="12" r="12" fill="#269edb"/><path fill="white" d="M5.2 11.6 18 6.7q1.2-.5 1 .8l-2.1 10.1q-.2 1.2-1.6.4l-4.1-3q-.7-.5 0-1.2l4.8-4.5-6.3 4.1q-.7.4-1.5.1l-3-.9q-1-.4 0-1Z"/></>,
  instagram: <><defs><linearGradient id="ig" x1="0" y1="1" x2=".6" y2="0"><stop stopColor="#ffbd43"/><stop offset=".48" stopColor="#f03569"/><stop offset="1" stopColor="#ac3fc4"/></linearGradient></defs><rect width="24" height="24" rx="7" fill="url(#ig)"/><g fill="none" stroke="white" strokeWidth="1.9"><rect x="4.7" y="4.7" width="14.6" height="14.6" rx="4.7"/><circle cx="12" cy="12" r="3.5"/></g><circle cx="16.7" cy="7.6" r="1.1" fill="white"/></>,
  youtube: <><rect y="3.4" width="24" height="17.2" rx="5.5" fill="#f33330"/><path fill="white" d="M10 8v8l6.5-4Z"/></>,
  blog: <><rect width="24" height="24" rx="7" fill="#9366d8"/><path fill="white" d="m6 15 9-9q1-1 2 0l1 1q1 1 0 2l-9 9-4 1Z"/><path stroke="#9366d8" d="m13 7 4 4"/></>,
  vk: <><rect width="24" height="24" rx="6" fill="#07f"/><path fill="white" d="M3 7h3c.4 4 2.2 6 3.8 6.3V7h2.9v3.7c1.6-.2 3.3-2.1 3.8-3.7h3.1a8 8 0 0 1-3.5 5c1.7.7 3.5 2.4 4.2 5h-3.2c-.7-1.6-2.1-3.4-4.4-3.6V17C6.5 17 3.3 13 3 7Z"/></>,
}
export function Platform({ channel }: { channel: Channel }) {
  return <svg viewBox="0 0 24 24" width="16" height="16" role="img" aria-label={channelName[channel]}>{icons[channel]}</svg>
}
export function State({ status }: { status: Status }) {
  const Icon = { draft: CircleDashed, planned: Clock3, published: CircleCheck }[status]
  return <Icon aria-label={statusName[status]} color={{ draft: '#8a8078', planned: '#746c64', published: '#268360' }[status]} />
}
export function Bulb() {
  return <svg width="30" height="32" viewBox="0 0 32 34" fill="none" stroke="#2c261e" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <g transform="rotate(12 16 17)"><path fill="#ffda65" d="M12 25q0-3-3-6a9 9 0 1 1 14 0q-3 3-3 6Z"/><path d="M12 27h8m-7 3h6m-4 2h2m-2-8-2-10 3 2 3-2-2 10M16 1v2M5 5l2 2m18 0 2-2M1 15h3m24 0h3"/></g>
  </svg>
}
