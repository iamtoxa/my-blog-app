import { expect, test } from 'bun:test'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { openStore } from '../src/store'

test('items persist across connections and a move preserves identity', () => {
  const dir = mkdtempSync(join(tmpdir(), 'blog-api-'))
  const path = join(dir, 'test.sqlite')
  let store = openStore(path)
  try {
    expect(store.list()).toEqual([])
    const idea = store.create({
      title: 'Идея', notes: '', channel: 'blog', date: null, time: null, status: 'draft',
    })
    const schedule = { date: '2028-02-29', time: '09:00', status: 'planned' } as const
    store.update(idea.id, schedule)
    store.close()
    store = openStore(path)
    expect(store.list('publication')).toEqual([{ ...idea, ...schedule }])
    expect(store.list('idea')).toEqual([])
    expect(store.remove(idea.id, 'idea')).toBe(false)
    expect(store.remove(idea.id, 'publication')).toBe(true)
  } finally {
    store.close()
    rmSync(dir, { recursive: true, force: true })
  }
})
