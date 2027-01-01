import { expect, test } from 'bun:test'
import { bankInput, boardStages, clearFilters, criteria, localDay, monthGrid, productionPeriod, shiftDay, shiftMonth, stageSteps, useUI, weekGrid } from './model'

test('calendar starts on Monday, includes leap days and handles six-week months', () => {
  const feb = monthGrid('2024-02-13')
  expect(feb[0]).toBe('2024-01-29')
  expect(feb).toContain('2024-02-29')
  expect(feb.at(-1)).toBe('2024-03-03')
  expect(monthGrid('2027-05-01')).toHaveLength(42)
  expect(shiftMonth('2026-12-31', 1)).toBe('2027-01-01')
  expect(shiftMonth('2027-03-31', -1)).toBe('2027-02-01')
})

test('weeks span year boundaries and respect the blog day, not the UTC day', () => {
  const days = weekGrid('2027-01-03')
  expect(days).toEqual(['2026-12-28', '2026-12-29', '2026-12-30', '2026-12-31', '2027-01-01', '2027-01-02', '2027-01-03'])
  expect(shiftDay(days[0], 7)).toBe('2027-01-04')
  expect(shiftDay(days[6], -7)).toBe('2026-12-27')
  expect(localDay(new Date('2026-12-31T21:15:00Z'), 'Europe/Moscow')).toBe('2027-01-01')
})

test('bank scopes exclude inactive decisions by default, archive also contains dated posts', () => {
  const filters = criteria({ ...clearFilters, search: '  Привет Test ', productionStage: 'ready', priority: 'high' })
  expect(filters).toEqual({ search: 'Привет Test', productionStage: 'ready', priority: 'high' })
  expect(criteria({ ...clearFilters, search: '   ' })).toEqual({})
  expect(bankInput('active', filters)).toEqual({ ...filters, kind: 'idea', archived: false, excludeDecisions: ['deferred', 'rejected'] })
  for (const decision of ['deferred', 'rejected'] as const) {
    expect(bankInput(decision, filters)).toEqual({ ...filters, kind: 'idea', archived: false, decision })
  }
  expect(bankInput('archive', filters)).toEqual({ ...filters, kind: 'all', archived: true })
})

test('workspace filters survive navigation; an editor move reveals the destination', () => {
  const { set, navigate } = useUI.getState()
  try {
    set({ search: 'Город', topicId: 'topic', week: true })
    navigate('ideas')
    expect(criteria(useUI.getState())).toEqual({})
    set({ channel: 'blog', section: 'archive', sort: 'rating_desc' })
    navigate('production')
    set({ scope: 'undated', decision: 'develop' })
    navigate('calendar')
    expect(criteria(useUI.getState())).toEqual({ search: 'Город', topicId: 'topic' })
    expect(useUI.getState().week).toBe(true)
    navigate('ideas')
    expect(useUI.getState()).toMatchObject({ channel: 'blog', section: 'archive', sort: 'rating_desc' })
    set({ page: 'calendar', selected: '2027-01-04', ...clearFilters })
    expect(criteria(useUI.getState())).toEqual({})
    navigate('production')
    expect(useUI.getState()).toMatchObject({ scope: 'undated', decision: 'develop' })
  } finally { useUI.setState(useUI.getInitialState(), true) }
})

test('custom periods, the selected ISO week and undated cards have distinct query scopes', () => {
  const dates = { dateFrom: '2027-01-01', dateTo: '2027-01-31' }
  const selected = '2027-01-04'
  expect(productionPeriod({ ...dates, scope: 'range' }, selected)).toEqual({ kind: 'publication', ...dates })
  expect(productionPeriod({ ...dates, scope: 'week' }, selected)).toEqual({ kind: 'publication', dateFrom: selected, dateTo: '2027-01-10' })
  expect(productionPeriod({ ...dates, scope: 'undated' }, selected)).toEqual({ kind: 'idea' })
  expect(productionPeriod({ ...dates, scope: 'all' }, selected)).toEqual({ kind: 'all' })
})

test('stage shortcuts are reversible down to null and never imply publication', () => {
  expect(stageSteps(null)).toEqual({ previous: undefined, next: 'idea' })
  for (const stage of boardStages) {
    const { next } = stageSteps(stage)
    expect(next).not.toBe('published')
    if (next) expect(stageSteps(next).previous).toBe(stage)
  }
  expect(stageSteps('ready')).toEqual({ previous: 'editing', next: undefined })
  expect(stageSteps('published')).toEqual({ previous: undefined, next: undefined })
})
