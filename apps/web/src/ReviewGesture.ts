import type { ReviewAction } from '@blog/shared'

type Point = Pick<PointerEvent, 'pointerId' | 'clientX' | 'clientY'>
export type ReviewStart = Point & { threshold: number }

export function reviewThreshold(width: number, height: number) {
  return Math.max(64, Math.min(120, Math.min(width, height) / 4))
}

// Always measure from pointerdown, never from the moving card or the furthest point reached.
export function reviewGesture(start: ReviewStart, event: Point & { type: string }) {
  if (event.pointerId !== start.pointerId || (event.type !== 'pointermove' && event.type !== 'pointerup')) return null
  const x = event.clientX - start.clientX
  const y = event.clientY - start.clientY
  const dx = Math.abs(x), dy = Math.abs(y)
  const distance = Math.max(dx, dy)
  if (distance <= 12) return null

  let direction: ReviewAction | undefined
  if (dx >= 1.25 * dy) direction = x < 0 ? 'reject' : 'approve'
  else if (dy >= 1.25 * dx) direction = y < 0 ? 'work' : 'defer'
  return {
    x, y, direction,
    progress: direction ? Math.min(1, distance / start.threshold) : 0,
    action: event.type === 'pointerup' && distance > start.threshold ? direction : undefined,
  }
}

export function reviewKey(event: Pick<KeyboardEvent, 'key' | 'repeat' | 'altKey' | 'ctrlKey' | 'metaKey' | 'shiftKey' | 'isComposing'>): ReviewAction | undefined {
  if (event.repeat || event.altKey || event.ctrlKey || event.metaKey || event.shiftKey || event.isComposing) return
  switch (event.key) {
    case 'ArrowLeft': return 'reject'
    case 'ArrowRight': return 'approve'
    case 'ArrowDown': return 'defer'
    case 'ArrowUp': return 'work'
  }
}
