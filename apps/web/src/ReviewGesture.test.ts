import { expect, test } from 'bun:test'
import { reviewGesture, reviewKey, reviewThreshold } from './ReviewGesture'

const start = { clientX: 185, clientY: 350, pointerId: 7, threshold: 90 }
function drag(x: number, y: number, type = 'pointerup', pointerId = start.pointerId) {
  return reviewGesture(start, { clientX: start.clientX + x, clientY: start.clientY + y, pointerId, type })
}
const keyboard = { repeat: false, altKey: false, ctrlKey: false, metaKey: false, shiftKey: false, isComposing: false }

test('threshold uses one quarter of the short side in CSS pixels, clamped to 64–120', () => {
  expect(reviewThreshold(220, 450)).toBe(64)
  expect(reviewThreshold(360, 640)).toBe(90)
  expect(reviewThreshold(640, 360)).toBe(90)
  expect(reviewThreshold(640, 700)).toBe(120)
})

for (const [x, y, key, action] of [
  [-100, 8, 'ArrowLeft', 'reject'], [100, -8, 'ArrowRight', 'approve'],
  [-8, 100, 'ArrowDown', 'defer'], [8, -100, 'ArrowUp', 'work'],
] as const) {
  test(`${key} and pointer release both mean ${action}, movement only previews it`, () => {
    expect(drag(x, y, 'pointermove')).toEqual({ x, y, direction: action, progress: 1, action: undefined })
    expect(drag(x, y)?.action).toBe(action)
    expect(reviewKey({ ...keyboard, key })).toBe(action)
  })
}

test('dead zone, indicator progress and strict release threshold use axis displacement', () => {
  expect(drag(0, 0)).toBeNull()
  expect(drag(12, -1)).toBeNull()
  expect(drag(-45, 0)).toMatchObject({ direction: 'reject', progress: 0.5 })
  expect(drag(89, 50)?.action).toBeUndefined()
  expect(drag(0, -90)?.action).toBeUndefined()
  expect(drag(0, -91)?.action).toBe('work')
})

test('dominance includes 1.25 exactly, but ambiguous diagonals have no indicator or action', () => {
  expect(drag(-100, 80)?.action).toBe('reject')
  expect(drag(-80, -100)?.action).toBe('work')
  for (const [x, y] of [[-100, 81], [-81, -100], [150, 150], [200, -210]]) {
    expect(drag(x, y)).toMatchObject({ direction: undefined, progress: 0, action: undefined })
  }
})

test('crossing the threshold does not latch a direction or authorize a different pointer', () => {
  expect(drag(170, 0, 'pointermove')?.direction).toBe('approve')
  expect(drag(20, 0)?.action).toBeUndefined()
  expect(drag(0, 150)?.action).toBe('defer')
  expect(drag(170, 0, 'pointerup', 8)).toBeNull()
  expect(drag(170, 0, 'pointercancel')).toBeNull()
  expect(drag(170, 0, 'lostpointercapture')).toBeNull()
})

test('ignore key repeats, modified arrows, composition and unrelated keys', () => {
  for (const flag of Object.keys(keyboard)) expect(reviewKey({ ...keyboard, key: 'ArrowUp', [flag]: true })).toBeUndefined()
  expect(reviewKey({ ...keyboard, key: 'Enter' })).toBeUndefined()
})
