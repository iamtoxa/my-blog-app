export const channels = ['telegram', 'instagram', 'youtube', 'blog', 'vk'] as const
export const statuses = ['planned', 'draft', 'published'] as const
export type Channel = typeof channels[number]
export type Status = typeof statuses[number]
export type ItemInput = {
  title: string; notes: string; channel: Channel; date: string | null; time: string | null; status: Status
}
export type Item = ItemInput & { id: string; createdAt: string }

export const formats = ['reel', 'carousel', 'photo', 'story', 'short', 'video', 'text', 'other'] as const
export const stages = ['idea', 'script', 'shooting', 'editing', 'ready', 'published'] as const
export const priorities = ['low', 'normal', 'high', 'urgent'] as const
export const decisions = ['new', 'develop', 'approved', 'deferred', 'rejected'] as const
export const sources = ['vidiq_owner', 'instagram_insights', 'public', 'manual', 'other'] as const
export const checkpoints = ['h24', 'h72', 'd7', 'custom'] as const
export type Format = typeof formats[number]
export type Stage = typeof stages[number]
export type Priority = typeof priorities[number]
export type Decision = typeof decisions[number]
export type Actor = 'owner' | 'producer' | 'system'
export type Settings = { name: string; timezone: string; officialStartDate: string; weeklyTarget: number; restWeekdays: number[] }
export type Topic = { id: string; name: string; description: string | null; color: string | null; sortOrder: number; archivedAt: string | null }
export type Shot = { id: string; position: number; description: string; durationSec: number | null; audioOrLine: string | null; notes: string | null }
export type Reference = { id: string; url: string; label: string; kind: 'inspiration' | 'source' | 'own_asset' | 'other' }
export type Card = Item & {
  revision: number; updatedAt: string; format: Format | null; topicId: string | null; tags: string[]
  hook: string | null; premise: string | null; script: string | null; shotPlan: Shot[]; references: Reference[]
  priority: Priority | null; decision: Decision | null; authorRating: number | null; decisionReason: string | null
  productionStage: Stage | null; estimatedDurationSec: number | null; effortMinutes: number | null
  origin: 'manual' | 'producer' | 'import' | 'legacy'; archivedAt: string | null
  externalPlatform: Channel | null; externalAccountId: string | null; externalAccountHandle: string | null
  externalMediaId: string | null; permalink: string | null; publishedAt: string | null; caption: string | null; importedAt: string | null
}
export type CardSummary = Omit<Card, 'script' | 'shotPlan' | 'references' | 'caption'>
export type ItemComment = {
  id: string; itemId: string; authorKind: Actor; createdAt: string; body: string; withdrawnAt?: string | null
  kind: 'feedback' | 'rationale' | 'production' | 'observation' | 'note'; idempotencyKey: string | null
}
export type ItemEvent = {
  id: string; itemId: string; field: string; oldValue: string | null; newValue: string | null; source: Actor; timestamp: string
}
export * from './routes'
export * from './assistant'
export * from './push'
export * from './inbox'
export * from './review'
