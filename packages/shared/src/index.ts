export const channels = ['telegram', 'instagram', 'youtube', 'blog', 'vk'] as const
export const statuses = ['planned', 'draft', 'published'] as const
export type Channel = typeof channels[number]
export type Status = typeof statuses[number]

export type ItemInput = {
  title: string
  notes: string
  channel: Channel
  date: string | null
  time: string | null
  status: Status
}

export type Item = ItemInput & { id: string; createdAt: string }
