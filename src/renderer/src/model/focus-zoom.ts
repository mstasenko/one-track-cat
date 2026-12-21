import type { EditSession, FocusZoomAmount, FocusZoomEffect, FocusZoomMode } from '@shared/types'
import { focusZoomAmountAtProgress, focusZoomDefaultTransitionDuration } from '@shared/focus-zoom'
import { clamp, makeId, timelineDuration } from './timeline'

export function focusCropAtTime(effect: FocusZoomEffect, outputTime: number): { zoom: number; left: number; top: number; width: number; height: number } {
  const progress = clamp((outputTime - effect.start) / Math.max(0.001, effect.duration), 0, 1)
  const amount = focusZoomAmountAtProgress(effect, progress)
  const zoom = 1 + (effect.zoom - 1) * amount
  const width = 1 / zoom
  return { zoom, left: clamp(effect.focusX - width / 2, 0, 1 - width), top: clamp(effect.focusY - width / 2, 0, 1 - width), width, height: width }
}

export function mapFocusPickToSource(
  effects: FocusZoomEffect[],
  outputTime: number,
  rawX: number,
  rawY: number
): [number, number] {
  const activeZoom = effects.find(
    (item) => item.mode !== 'circle' && outputTime >= item.start && outputTime <= item.start + item.duration
  )
  if (!activeZoom) return [rawX, rawY]
  const crop = focusCropAtTime(activeZoom, outputTime)
  return [crop.left + rawX * crop.width, crop.top + rawY * crop.height]
}

export function focusCameraTransformAtTime(
  effects: FocusZoomEffect[],
  outputTime: number,
  frame = { left: 0, top: 0, width: 1, height: 1 }
): string | undefined {
  const effect = effects.find((item) => outputTime >= item.start && outputTime <= item.start + item.duration)
  if (!effect || effect.mode === 'circle') return undefined
  const crop = focusCropAtTime(effect, outputTime)
  // Export zooms after the Short crop. Map that crop-local camera back into
  // the full-source preview, keeping the red guide and overlays stationary.
  const left = Number(((frame.left * (1 / crop.zoom - 1) - frame.width * crop.left) * 100).toFixed(6))
  const top = Number(((frame.top * (1 / crop.zoom - 1) - frame.height * crop.top) * 100).toFixed(6))
  return `scale(${crop.zoom}) translate(${left}%, ${top}%)`
}

function trimFocusZoomsAroundRange(effects: FocusZoomEffect[], start: number, end: number): FocusZoomEffect[] {
  const result: FocusZoomEffect[] = []
  for (const item of effects) {
    const itemEnd = item.start + item.duration
    if (itemEnd <= start || item.start >= end) {
      result.push(item)
      continue
    }
    if (item.start < start - 0.001) {
      result.push({ ...item, duration: start - item.start })
    }
    if (itemEnd > end + 0.001) {
      result.push({ ...item, id: makeId('zoom'), start: end, duration: itemEnd - end })
    }
  }
  return result
}

export function addFocusZoom(session: EditSession, start: number, end: number, zoom: FocusZoomAmount, focusX: number, focusY: number,
  transitionDuration = focusZoomDefaultTransitionDuration, mode?: FocusZoomMode): EditSession {
  const duration = timelineDuration(session.segments)
  const effect: FocusZoomEffect = { id: makeId('zoom'), start: clamp(start, 0, duration), duration: Math.max(0.001, Math.min(end, duration) - Math.max(start, 0)), transitionDuration,
    ...(mode === undefined ? {} : { mode }), zoom, focusX: clamp(focusX, 0, 1), focusY: clamp(focusY, 0, 1) }
  const focusZooms = trimFocusZoomsAroundRange(session.focusZooms, effect.start, effect.start + effect.duration)
  return { ...session, focusZooms: [...focusZooms, effect].sort((left, right) => left.start - right.start) }
}

export function removeFocusZoomFromRange(session: EditSession, start: number, end: number): EditSession {
  return { ...session, focusZooms: trimFocusZoomsAroundRange(session.focusZooms, start, end) }
}
