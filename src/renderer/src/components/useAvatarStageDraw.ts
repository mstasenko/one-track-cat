import { useLayoutEffect, useRef } from 'react'
import type { AvatarSettings } from '@shared/types'
import { applyAvatarSettings } from '../avatar/speech'
import type { AvatarPose } from '../avatar/types'
import type { AvatarRenderer } from '../avatar/webgl'

const FRAME_MS = 1000 / 15

interface StageLook {
  settings: AvatarSettings
  droneDetached: boolean
}

function prefersReducedMotion(): boolean {
  return typeof window.matchMedia === 'function' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/**
 * The stage cat's preview pose. At 0 s it is the still frontal pose; later it is a slow look from side to side while
 * the cat says a few words, so a wardrobe item is seen from more than the front, with the item's own animation.
 */
export function stagePose({ settings, droneDetached }: StageLook, seconds: number): Partial<AvatarPose> {
  const turn = (period: number): number => Math.sin((seconds * 2 * Math.PI) / period)
  const syllables = Math.max(0, turn(0.42)) * Math.max(0, turn(5))
  return applyAvatarSettings({ yaw: 28 * turn(7), pitch: 4 * turn(11), roll: 0, open: 0.45 * syllables, droneDetached }, settings, seconds)
}

/**
 * Draws the stage cat of StaticAvatarCanvas: one still picture per change, or while the wardrobe points at an item
 * (`turning`) a turning, talking cat. The turn draws at most 15 pictures a second and fewer when they cost more, and
 * draws the newest settings at its next picture, so a sweep across the list costs one draw however many items it passes.
 * Under prefers-reduced-motion the pointed-at item is drawn still, like any other change.
 *
 * Layout effects throughout: a new canvas size (wide neckwear) clears the picture, and the next one must be on the
 * canvas before the browser paints, or the cat blinks.
 */
export function useAvatarStageDraw(
  rendererRef: React.RefObject<AvatarRenderer | null>,
  epoch: number,
  settings: AvatarSettings,
  droneDetached: boolean,
  turning: boolean,
  size: { width: number; height: number }
): void {
  const latest = useRef<StageLook>({ settings, droneDetached })
  const moving = turning && !prefersReducedMotion()
  const { width, height } = size

  useLayoutEffect(() => { latest.current = { settings, droneDetached } }, [settings, droneDetached])

  useLayoutEffect(() => {
    const renderer = rendererRef.current
    if (moving || !renderer || renderer.isContextLost()) return
    renderer.draw(stagePose({ settings, droneDetached }, 0), true)
  }, [rendererRef, epoch, settings, droneDetached, moving])

  // The turn starts from the still frontal picture, at once. A new canvas size restarts it, so the cleared canvas gets
  // its picture before the next paint instead of at the next paced one.
  useLayoutEffect(() => {
    const renderer = rendererRef.current
    if (!moving || !renderer) return
    const start = performance.now()
    let frame = 0
    let lastDraw = start
    let cost = 0
    let measuring = false
    let drawn = latest.current
    const draw = (now: number): void => {
      drawn = latest.current
      renderer.draw(stagePose(drawn, (now - start) / 1000), true)
      lastDraw = now
    }
    const tick = (now: number): void => {
      frame = requestAnimationFrame(tick)
      // The frame after a draw shows its whole cost: the sculpt here plus the GPU and compositor work elsewhere.
      if (measuring) cost = now - lastDraw
      // A new item waits for twice that cost, the turn for four times: the page keeps at least half of its time.
      const wait = Math.max(FRAME_MS, (latest.current === drawn ? 4 : 2) * cost)
      measuring = now >= lastDraw + wait && !renderer.isContextLost()
      if (measuring) draw(now)
    }
    draw(start)
    frame = requestAnimationFrame(tick)
    return () => { cancelAnimationFrame(frame) }
  }, [rendererRef, epoch, moving, width, height])
}
