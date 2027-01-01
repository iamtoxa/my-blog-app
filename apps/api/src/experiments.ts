import type { Database } from 'bun:sqlite'
import { z } from 'zod'
import { fail, once, operation, type Actor } from './domain'
import { idempotencyKey, page, pagination, utc, windows } from './analytics-common'

export function initExperiments(db: Database) {
  db.transaction(() => db.run(`
    CREATE TABLE IF NOT EXISTS experiments (
      id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, hypothesis TEXT NOT NULL,
      targetMetric TEXT NOT NULL, targetCheckpoint TEXT NOT NULL CHECK(targetCheckpoint IN ('h24','h72','d7')),
      comparisonRule TEXT NOT NULL, successCondition TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('draft','active','concluded','cancelled')),
      startedAt TEXT, endedAt TEXT, result TEXT, conclusion TEXT, nextAction TEXT,
      createdAt TEXT NOT NULL, updatedAt TEXT NOT NULL, revision INTEGER NOT NULL CHECK(revision >= 1)
    );
    CREATE INDEX IF NOT EXISTS experiments_status ON experiments(status, createdAt DESC, id DESC);
    CREATE INDEX IF NOT EXISTS experiments_created ON experiments(createdAt DESC, id DESC);
    CREATE TABLE IF NOT EXISTS experiment_items (
      experimentId TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
      itemId TEXT NOT NULL REFERENCES items(id) ON DELETE CASCADE,
      variant TEXT NOT NULL DEFAULT 'unspecified' CHECK(variant IN ('control','test','unspecified')),
      note TEXT, PRIMARY KEY (experimentId, itemId)
    );
    CREATE INDEX IF NOT EXISTS experiment_items_by_item ON experiment_items(itemId, experimentId);
    CREATE TABLE IF NOT EXISTS experiment_history (
      experimentId TEXT NOT NULL REFERENCES experiments(id) ON DELETE CASCADE,
      revision INTEGER NOT NULL, actor TEXT NOT NULL, recordedAt TEXT NOT NULL,
      experiment TEXT NOT NULL, evidence TEXT, PRIMARY KEY (experimentId, revision)
    );
  `)).immediate()
}

const id = z.uuid()
const expectedRevision = z.int().positive()
const status = z.enum(['draft', 'active', 'concluded', 'cancelled'])
const variant = z.enum(['control', 'test', 'unspecified'])
const text = z.string().trim().min(1).max(10000)
const optionalText = z.string().trim().max(10000).nullable().optional()
const fields = z.strictObject({
  title: text.max(140), hypothesis: text, targetMetric: text.max(100),
  targetCheckpoint: z.enum(['h24', 'h72', 'd7']), comparisonRule: text, successCondition: text,
  status: status.optional(), startedAt: utc.nullish(), endedAt: utc.nullish(),
  result: optionalText, conclusion: optionalText, nextAction: optionalText,
})
const pair = z.strictObject({ experimentId: id, itemId: id })
type Experiment = Required<z.infer<typeof fields>> & { id: string; createdAt: string; updatedAt: string; revision: number }
type Link = z.infer<typeof pair> & { variant: z.infer<typeof variant>; note: string | null }
type LinkedCard = Link & {
  title: string; channel: string; date: string | null; status: string; publishedAt: string | null
  externalPlatform: string | null; externalAccountId: string | null
}

export function experimentLinksForItem(db: Database, itemId: string) {
  return db.query<Link & Pick<Experiment, 'title' | 'hypothesis' | 'status'>, [string]>(`
    SELECT l.*, e.title, e.hypothesis, e.status FROM experiment_items l
    JOIN experiments e ON e.id = l.experimentId WHERE l.itemId = ? ORDER BY e.rowid DESC`).all(itemId)
}

function read(db: Database, id: string, revision?: number) {
  const row = db.query<Experiment, [string]>('SELECT * FROM experiments WHERE id = ?').get(id)
  if (!row) fail('NOT_FOUND', 'Эксперимент не найден')
  if (revision !== undefined && row.revision !== revision) {
    fail('CONFLICT', 'Эксперимент изменился. Перечитайте его перед сохранением.', row.revision)
  }
  return row
}


const rawMetrics = ['views', 'reach', 'likes', 'comments', 'shares', 'saves', 'follows', 'profileVisits',
  'nonFollowerReach', 'followerReach', 'nonFollowerReachPct', 'totalWatchTimeMs', 'avgWatchTimeMs',
  'durationSec', 'avgWatchedPct', 'skipRatePct'] as const
type Snapshot = Record<typeof rawMetrics[number], number | null> & {
  itemId: string; source: string; capturedAt: string; publishedAt: string; ageMinutes: number; qualityNote: string | null
}
function measure(row: Snapshot, metric: string) {
  const direct = rawMetrics.find(key => key === metric)
  if (direct) return row[direct]
  const ratio = /^(saves|shares)Per(View|Reach)$/.exec(metric)
  if (!ratio) return null
  const numerator = ratio[1] === 'saves' ? row.saves : row.shares
  const denominator = ratio[2] === 'View' ? row.views : row.reach
  return numerator !== null && denominator ? numerator / denominator : null
}

function compare(db: Database, e: Experiment) {
  const links = db.query<LinkedCard, [string]>(`
    SELECT l.*, i.title, i.channel, i.date, i.status, i.publishedAt, i.externalPlatform, i.externalAccountId
    FROM experiment_items l JOIN items i ON i.id = l.itemId WHERE l.experimentId = ? ORDER BY l.rowid`).all(e.id)
  const window = windows[e.targetCheckpoint]
  const target = window.hours * 60
  const tolerance = window.tolerance * 60
  // Select by distance, not by metric availability: a missing observation must not bias the sample.
  const rows = db.query<Snapshot, [number, string, string, number, number]>(`
    WITH ranked AS (
      SELECT s.*, row_number() OVER (PARTITION BY s.itemId, s.source
        ORDER BY abs(round((julianday(s.capturedAt) - julianday(s.publishedAt)) * 86400000) - ?), s.capturedAt DESC) AS position
      FROM experiment_items l JOIN publication_metric_snapshots s ON s.itemId = l.itemId
      JOIN items i ON i.id = l.itemId
      WHERE l.experimentId = ? AND s.checkpoint = ? AND s.ageMinutes BETWEEN ? AND ?
        AND i.status = 'published' AND julianday(s.publishedAt) = julianday(i.publishedAt)
    ) SELECT * FROM ranked WHERE position = 1 ORDER BY source, itemId`).all(
    target * 60000, e.id, e.targetCheckpoint, target - tolerance, target + tolerance,
  )
  const cards = new Map(links.map(link => [link.itemId, link]))
  const groups = new Map<string, {
    source: string; platform: string; accountId: string | null; variant: Link['variant']
    sampleSize: number; mean: number | null
  }>()
  const measured = new Set<string>()
  const observations = rows.map(row => {
    const link = cards.get(row.itemId)!
    const platform = link.externalPlatform ?? link.channel
    const accountId = link.externalAccountId
    const key = JSON.stringify([row.source, platform, accountId])
    for (const variant of ['control', 'test', link.variant] as const) {
      const groupKey = key + variant
      if (!groups.has(groupKey)) groups.set(groupKey, { source: row.source, platform, accountId, variant, sampleSize: 0, mean: null })
    }
    const group = groups.get(key + link.variant)!
    const value = measure(row, e.targetMetric)
    if (value !== null) {
      measured.add(row.itemId)
      group.mean = ((group.mean ?? 0) * group.sampleSize + value) / (group.sampleSize + 1)
      group.sampleSize++
    }
    return { itemId: row.itemId, variant: link.variant, source: row.source, platform, accountId,
      capturedAt: row.capturedAt, ageMinutes: row.ageMinutes, value, qualityNote: row.qualityNote }
  })
  const samples = [...groups.values()]
  const warnings: string[] = []
  if (!samples.length || samples.some(g => g.variant !== 'unspecified' && g.sampleSize < 3)) {
    warnings.push('Мало наблюдений: нужно хотя бы по 3 сопоставимые публикации в контроле и тесте для каждого источника.')
  }
  if (links.length > measured.size) warnings.push(`Без подходящего замера метрики: ${links.length - measured.size}.`)
  if (links.some(link => link.variant === 'unspecified')) warnings.push('Карточки без варианта не входят в контроль или тест.')
  if (rows.some(row => row.qualityNote)) warnings.push('У замеров есть замечания к качеству данных.')
  if (samples.some(g => !g.accountId)) warnings.push('Не для всех публикаций известен аккаунт.')
  return { links, summary: { targetMetric: e.targetMetric, targetCheckpoint: e.targetCheckpoint,
    sampleSize: measured.size, missingCount: links.length - measured.size, groups: samples, observations, warnings,
    method: 'Ближайший по возрасту замер на карточку и источник. Среднее по известным значениям внутри группы; PerView и PerReach — доли, не проценты.' } }
}

function save(db: Database, e: Experiment, actor: Actor, recordDecision = e.status === 'concluded') {
  e.result ||= null
  e.conclusion ||= null
  e.nextAction ||= null
  if (e.startedAt && e.endedAt && Date.parse(e.startedAt) > Date.parse(e.endedAt)) {
    fail('INVALID_ARGUMENT', 'Окончание не может быть раньше начала')
  }
  if (e.status === 'concluded' && (!e.result || !e.conclusion)) {
    fail('INVALID_ARGUMENT', 'Укажите результат и вывод эксперимента')
  }
  const values = [e.title, e.hypothesis, e.targetMetric, e.targetCheckpoint, e.comparisonRule, e.successCondition,
    e.status, e.startedAt, e.endedAt, e.result, e.conclusion, e.nextAction, e.updatedAt, e.revision, e.id]
  if (e.revision === 1) {
    db.query(`INSERT INTO experiments (title, hypothesis, targetMetric, targetCheckpoint, comparisonRule,
      successCondition, status, startedAt, endedAt, result, conclusion, nextAction, updatedAt, revision, id, createdAt)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values, e.createdAt)
  } else {
    db.query(`UPDATE experiments SET title=?, hypothesis=?, targetMetric=?, targetCheckpoint=?, comparisonRule=?,
      successCondition=?, status=?, startedAt=?, endedAt=?, result=?, conclusion=?, nextAction=?, updatedAt=?, revision=?
      WHERE id=?`).run(...values)
  }
  // Preserve the actual sample and limitations even after new snapshots arrive or links change.
  const evidence = recordDecision ? JSON.stringify(compare(db, e)) : null
  db.query(`INSERT INTO experiment_history (experimentId, revision, actor, recordedAt, experiment, evidence)
    VALUES (?, ?, ?, ?, ?, ?)`).run(e.id, e.revision, actor, e.updatedAt, JSON.stringify(e), evidence)
  return { experiment: e }
}

export const experiments = {
  list_experiments: operation('Список экспериментов по состоянию и теме связанных карточек, от новых к старым.',
    z.strictObject({ status: status.optional(), topicId: id.optional(), ...page }), ({ db }, input) => {
      const { limit = 25, topicId, status, cursor } = input
      const { encode, after } = pagination(['experiments', status, topicId], cursor)
      const filters: string[] = []
      const params: (string | number)[] = []
      if (status) { filters.push('e.status = ?'); params.push(status) }
      if (after) { filters.push('(e.createdAt, e.id) < (?, ?)'); params.push(after.time, after.id) }
      if (topicId) {
        filters.push(`EXISTS (SELECT 1 FROM experiment_items l JOIN items i ON i.id=l.itemId
          WHERE l.experimentId=e.id AND i.topicId=?)`)
        params.push(topicId)
      }
      const rows = db.query<Experiment, (string | number)[]>(`
        SELECT e.* FROM experiments e ${filters.length ? 'WHERE ' + filters.join(' AND ') : ''}
        ORDER BY e.createdAt DESC, e.id DESC LIMIT ?`).all(...params, limit + 1)
      const last = rows[limit - 1]
      return { experiments: rows.slice(0, limit), nextCursor: rows.length > limit ? encode(last.createdAt, last.id) : null }
    }),
  get_experiment: operation('Гипотеза, карточки, сопоставимые замеры и история выводов без автоматического решения.',
    z.strictObject({ id }), ({ db }, { id }) => {
      const experiment = read(db, id)
      const { links, summary } = compare(db, experiment)
      const history = db.query<{ actor: Actor; recordedAt: string; experiment: string; evidence: string }, [string]>(`
        SELECT actor, recordedAt, experiment, evidence FROM experiment_history
        WHERE experimentId = ? AND evidence IS NOT NULL ORDER BY revision DESC`).all(id)
        .map(row => ({ ...row, experiment: JSON.parse(row.experiment), evidence: JSON.parse(row.evidence) }))
      return { experiment, links, summary: { ...summary, history } }
    }),
  create_experiment: operation('Создать эксперимент с гипотезой и заранее выбранным критерием.',
    fields.extend({ idempotencyKey }), (store, input, actor) => {
      const { idempotencyKey, ...data } = input
      const { value } = once(store, `create_experiment:${actor}`, idempotencyKey, data, () => {
        const now = new Date().toISOString()
        const id = crypto.randomUUID()
        save(store.db, { status: 'draft', startedAt: null, endedAt: null, result: null, conclusion: null,
          nextAction: null, ...data, id, createdAt: now, updatedAt: now, revision: 1 }, actor)
        return { id }
      })
      return { experiment: read(store.db, (value as { id: string }).id) }
    }),
  update_experiment: operation('Изменить только указанные поля эксперимента с проверкой ревизии.',
    z.strictObject({ id, expectedRevision, changes: fields.partial() }), ({ db }, { id, expectedRevision, changes }, actor) => {
      const e = read(db, id, expectedRevision)
      if (!Object.keys(changes).length) fail('INVALID_ARGUMENT', 'Укажите изменения')
      const updated = { ...e, ...changes, updatedAt: new Date().toISOString(), revision: e.revision + 1 }
      const decisionChanged = updated.status === 'concluded' && (e.status !== 'concluded' ||
        updated.result !== e.result || updated.conclusion !== e.conclusion || updated.nextAction !== e.nextAction)
      return save(db, updated, actor, decisionChanged)
    }),
  link_experiment_item: operation('Связать идею или публикацию с экспериментом либо уточнить вариант и заметку.',
    pair.extend({ variant: variant.optional(), note: optionalText }), (store, input) => {
      const { experimentId, itemId } = input
      const { db } = store
      read(db, experimentId)
      store.read(itemId)
      const old = db.query<Link, [string, string]>('SELECT * FROM experiment_items WHERE experimentId=? AND itemId=?').get(experimentId, itemId)
      const link: Link = { experimentId, itemId, variant: input.variant ?? old?.variant ?? 'unspecified',
        note: input.note === undefined ? old?.note ?? null : input.note || null }
      if (old && old.variant === link.variant && old.note === link.note) return { link, action: 'unchanged' }
      db.query(`INSERT INTO experiment_items (experimentId,itemId,variant,note) VALUES (?,?,?,?)
        ON CONFLICT(experimentId,itemId) DO UPDATE SET variant=excluded.variant,note=excluded.note`)
        .run(experimentId, itemId, link.variant, link.note)
      return { link, action: old ? 'updated' : 'created' }
    }),
  unlink_experiment_item: operation('Убрать только связь с экспериментом. Карточка останется на месте.', pair,
    ({ db }, { experimentId, itemId }) => ({ removed: db.query('DELETE FROM experiment_items WHERE experimentId=? AND itemId=?')
      .run(experimentId, itemId).changes > 0 })),
  conclude_experiment: operation('Зафиксировать явный вывод, результат с ограничениями и следующий шаг в истории.',
    z.strictObject({ id, expectedRevision, result: text, conclusion: text, nextAction: optionalText }),
    ({ db }, { id, expectedRevision, ...decision }, actor) => {
      const e = read(db, id, expectedRevision)
      const now = new Date().toISOString()
      return save(db, { ...e, ...decision, status: 'concluded', endedAt: e.endedAt ?? now,
        updatedAt: now, revision: e.revision + 1 }, actor)
    }),
}
