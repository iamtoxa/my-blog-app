import type { AssistantCategory } from './index'

export type PushSettings = {
  enabled: boolean
  categories: Record<AssistantCategory, boolean>
  started: boolean
  progress: boolean
  completed: boolean
  errors: boolean
  questions: boolean
  detailed: boolean
  quietStart: string | null
  quietEnd: string | null
  urgentBypass: boolean
}

export type PushDevice = {
  id: string
  label: string
  active: boolean
  createdAt: string
  lastAcceptedAt: string | null
}
