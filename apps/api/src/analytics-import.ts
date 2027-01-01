import { channels, formats, type Card, type Format } from '@blog/shared'
import { z } from 'zod'
import { fail, once, operation } from './domain'
import type { Store } from './store'
import { instagramLink } from './permalink'
import { handle, idempotencyKey, iso, localClock, opaqueId, utc } from './analytics-common'

const mediaSchema = z.strictObject({
  platform: z.enum(channels), accountId: opaqueId, accountHandle: handle, mediaId: opaqueId,
  permalink: z.url({ protocol: /^https?$/ }).max(2048).regex(/^https?:\/\//i),
  publishedAt: utc, caption: z.string().max(10000).nullish(), format: z.enum(formats),
  title: z.string().trim().min(1).max(140).optional(), targetItemId: z.uuid().optional(), idempotencyKey,
})
type Media = z.infer<typeof mediaSchema>

const labels: Record<Format, string> = {
  reel: 'Reels', carousel: 'Карусель', photo: 'Фото', story: 'История', short: 'Shorts',
  video: 'Видео', text: 'Текст', other: 'Публикация',
}


function noteLinks(notes: string) {
  const links = new Set<string>()
  for (const match of notes.matchAll(/(?:^|[\s(\[<«"'：:])(https?:\/\/[^\s<>"'«»]+)/gi)) {
    const link = instagramLink(match[1].replace(/[)\].,;:!]+$/, ''))
    if (link) links.add(link)
  }
  return links
}

function matchItem(store: Store, media: Media, canonical: string | null) {
  const { platform, mediaId, accountId, targetItemId } = media
  const byId = store.db.query<{ id: string }, [string, string, string]>(`SELECT id FROM items
    WHERE externalPlatform = ? AND externalAccountId = ? AND externalMediaId = ?`).get(platform, accountId, mediaId)
  const ids = new Set<string>()
  if (byId) ids.add(byId.id)
  if (targetItemId) ids.add(targetItemId)
  if (canonical) {
    for (const row of store.db.query<{ id: string }, [string]>(
      'SELECT id FROM items WHERE permalink = ?',
    ).all(canonical)) ids.add(row.id)

    // Only search legacy candidates. Never treat a link in an idea or a linked post's notes as its identity.
    const legacy = store.db.query<Pick<Card, 'id' | 'permalink' | 'notes'>, []>(`SELECT id, permalink, notes FROM items
      WHERE channel = 'instagram' AND status = 'published'
        AND (externalMediaId IS NULL OR externalAccountId IS NULL OR externalPlatform IS NULL)
        AND (permalink IS NOT NULL OR instr(lower(notes), 'instagram.com/') > 0)`)
    for (const row of legacy.iterate()) {
      if (row.permalink) {
        if (instagramLink(row.permalink) === canonical) ids.add(row.id)
      } else {
        const links = noteLinks(row.notes)
        if (!links.has(canonical)) continue
        if (links.size !== 1) fail('CONFLICT', 'В заметке несколько ссылок на публикации')
        ids.add(row.id)
      }
    }
  }
  if (ids.size > 1) fail('CONFLICT', 'Внешний ID, ссылка или выбранная карточка указывают на разные записи')
  const [id] = ids
  if (!id) return null
  const item = store.read(id)
  if (item.channel !== platform || (item.externalPlatform && item.externalPlatform !== platform)
    || (item.externalMediaId && item.externalMediaId !== mediaId)
    || (item.externalAccountId && item.externalAccountId !== accountId)) {
    fail('CONFLICT', 'Карточка уже связана с другой публикацией или аккаунтом', item.revision)
  }
  if (byId && item.status !== 'published') {
    fail('CONFLICT', 'Автор отменил факт публикации. Сначала подтвердите его в карточке.', item.revision)
  }
  if (!byId && (item.archivedAt || !item.date || (targetItemId ? item.status !== 'planned' : item.status !== 'published'))) {
    fail('CONFLICT', 'Для привязки выберите активную запланированную запись', item.revision)
  }
  return item
}

export const importMedia = operation('Привязать или импортировать опубликованный материал без изменения авторского текста.',
  mediaSchema, (store, input, actor) => {
    const url = new URL(input.permalink)
    if (url.username || url.password) fail('INVALID_ARGUMENT', 'Ссылка не должна содержать данные для входа')
    const canonical = input.platform === 'instagram' ? instagramLink(input.permalink) : null
    url.hash = ''
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_.*|igsh|igshid|fbclid|gclid)$/i.test(key)) url.searchParams.delete(key)
    }
    const media = { ...input, publishedAt: iso(input.publishedAt), permalink: canonical ?? url.href }
    const { value, repeated } = once(store, 'upsert_published_media', input.idempotencyKey, media, () => {
      const item = matchItem(store, media, canonical)
      const fields: Partial<Card> = {
        ...localClock(store.settings().timezone)(media.publishedAt),
        status: 'published', productionStage: 'published', publishedAt: media.publishedAt,
        externalPlatform: media.platform, externalAccountId: media.accountId, externalMediaId: media.mediaId,
        permalink: media.permalink, format: item?.format ?? media.format,
      }
      if (media.accountHandle !== undefined) fields.externalAccountHandle = media.accountHandle || null
      if (media.caption !== undefined) fields.caption = media.caption?.trim() ? media.caption : null
      if (!item) {
        const caption = media.caption?.trim().split(/\r?\n/, 1)[0].slice(0, 140).replace(/[\uD800-\uDBFF]$/, '')
        const created = store.insert({ ...fields, channel: media.platform, origin: 'import', notes: '',
          title: media.title ?? (caption || `${labels[media.format]} без подписи`), importedAt: iso(Date.now()),
        }, actor)
        return { id: created.id, action: 'created' }
      }
      if (item.importedAt && Object.keys(fields).every(key => item[key as keyof Card] === fields[key as keyof Card])) {
        return { id: item.id, action: 'unchanged' }
      }
      store.patch(item.id, { ...fields, importedAt: iso(Date.now()) }, item.revision, actor)
      return { id: item.id, action: 'updated' }
    })
    const result = value as { id: string; action: 'created' | 'updated' | 'unchanged' }
    return { item: store.read(result.id), action: repeated ? 'unchanged' : result.action }
  })
