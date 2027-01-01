import { channels, decisions, formats, priorities, reviewCommentLimit, stages } from '@blog/shared'
import { z } from 'zod'
import { id, publicationFields } from './validation'

export const nonempty = (value: object) => Object.keys(value).length > 0
export const unique = (values: unknown[]) => new Set(values).size === values.length
export const blankToNull = (value: string | null) => value?.trim() ? value : null
const text = (limit: number) => z.string().max(limit).nullable()
const http = z.url({ protocol: /^https?$/ }).max(4096).regex(/^https?:\/\//i).refine(value => {
  const url = URL.parse(value)
  return url !== null && !url.username && !url.password
}, 'Укажите ссылку HTTP(S) без данных входа')
const shot = z.strictObject({
  id: id.optional(), position: z.int().nonnegative(), description: z.string().trim().min(1).max(10000),
  durationSec: z.number().nonnegative().nullable().optional(),
  audioOrLine: text(10000).optional(), notes: text(10000).optional(),
})
const reference = z.strictObject({
  id: id.optional(), url: http, label: z.string().trim().min(1).max(500),
  kind: z.enum(['inspiration', 'source', 'own_asset', 'other']),
})
const utc = z.iso.datetime().max(24)
export const rating = z.int().min(0).max(10).nullable()
export const decision = z.enum(decisions).nullable()
export const reasonLimit = 4000
export const reason = text(reasonLimit)
export const commentBody = z.string().max(reviewCommentLimit)
export const requestKey = z.string().trim().min(1).max(255).regex(/^[^\x00-\x1f]+$/)
const stage = z.enum(stages)
export const workStage = stage.exclude(['published']).nullable()
export const draft = z.strictObject({
  ...publicationFields.shape,
  date: publicationFields.shape.date.nullable().optional(), time: publicationFields.shape.time.optional(),
  status: publicationFields.shape.status.optional(), notes: publicationFields.shape.notes.optional(),
  format: z.enum(formats).nullable().optional(), topicId: id.nullable().optional(),
  tags: z.array(z.string().trim().min(1).max(140)).max(15)
    .refine(tags => unique(tags.map(tag => tag.toLowerCase())), 'Метки должны быть уникальны').optional(),
  hook: text(500).optional(), premise: text(2000).optional(), script: text(30000).optional(),
  shotPlan: z.array(shot).max(500).refine(shots => unique(shots.map(s => s.position)),
    'Номера кадров должны быть уникальны').optional(),
  references: z.array(reference).max(30).optional(), priority: z.enum(priorities).nullable().optional(),
  decision: decision.optional(), authorRating: rating.optional(), decisionReason: reason.optional(),
  productionStage: stage.nullable().optional(), estimatedDurationSec: z.number().positive().nullable().optional(),
  effortMinutes: z.int().nonnegative().nullable().optional(), publishedAt: utc.nullable().optional(),
  permalink: z.union([http, z.string().trim().length(0)]).nullable().optional(), caption: text(10000).optional(),
})

// Import also goes through the store, but these fields are never accepted in a public draft/PATCH.
export const internal = draft.extend({
  origin: z.enum(['manual', 'producer', 'legacy', 'import']).optional(), archivedAt: utc.nullable().optional(),
  externalPlatform: z.enum(channels).nullable().optional(),
  externalAccountId: z.string().trim().min(1).max(512).nullable().optional(),
  externalAccountHandle: text(512).optional(), externalMediaId: z.string().trim().min(1).max(512).nullable().optional(),
  importedAt: utc.nullable().optional(),
})
