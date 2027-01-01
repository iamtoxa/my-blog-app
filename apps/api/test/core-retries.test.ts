import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Card, ItemComment } from '@blog/shared'
import { createApp } from '../src/app'
import { core } from '../src/core'
import { openStore } from '../src/store'

const draft = { title: 'Пробный кадр', channel: 'blog' } as const

test('a stale revision on a second SQLite connection cannot overwrite a committed edit', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pero-concurrent-'))
  const path = join(dir, 'test.sqlite')
  const first = openStore(path)
  const second = openStore(path)
  try {
    const item = first.db.transaction(() => first.insert(draft, 'owner')).immediate()
    const stale = second.read(item.id)
    const edited = first.db.transaction(() => first.patch(item.id, { script: 'Новый сценарий' }, item.revision, 'owner')).immediate()
    const overwrite = second.db.transaction(() => second.patch(item.id, { script: 'Другая версия' }, stale.revision, 'producer'))
    expect(() => overwrite.immediate()).toThrow(expect.objectContaining({ code: 'CONFLICT', currentRevision: 2 }))
    expect(second.read(item.id)).toEqual(edited)
  } finally {
    first.close()
    second.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

test('retrying create and append uses the wrapper’s idempotency records, not duplicate rows', () => {
  const store = openStore(':memory:')
  try {
    createApp(store, 'test-secret')
    const idempotencyKey = crypto.randomUUID()
    const create = (title: string) => store.db.transaction(() => core.create_item_v2.run(store,
      { ...draft, title, idempotencyKey }, 'producer')).immediate() as { item: Card; created: boolean }
    const first = create(draft.title)
    expect(first.created).toBe(true)
    expect(create(draft.title)).toEqual({ item: first.item, created: false })
    expect(() => create('Другая карточка')).toThrow()
    const append = (body: string) => store.db.transaction(() => core.append_item_comment.run(store,
      { itemId: first.item.id, body, idempotencyKey }, 'producer')).immediate() as { comment: ItemComment }
    const comment = append('Обсудить')
    expect(append('Обсудить')).toEqual(comment)
    expect(() => append('Подмена')).toThrow()
    expect(store.list()).toHaveLength(1)
    expect(store.db.query('SELECT count(*) AS n FROM item_comments').get()).toEqual({ n: 1 })
    expect(store.read(first.item.id)).toEqual(first.item)
  } finally {
    store.close()
  }
})
