import { expect, test } from 'bun:test'
import { monthGrid, shiftMonth } from './model'

test('calendar starts on Monday, includes leap days and handles six-week months', () => {
  const feb = monthGrid('2024-02-13')
  expect(feb[0]).toBe('2024-01-29')
  expect(feb).toContain('2024-02-29')
  expect(feb.at(-1)).toBe('2024-03-03')
  expect(monthGrid('2027-05-01')).toHaveLength(42)
  expect(shiftMonth('2026-12-31', 1)).toBe('2027-01-01')
  expect(shiftMonth('2027-03-31', -1)).toBe('2027-02-01')
})
