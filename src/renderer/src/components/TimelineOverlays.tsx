import type { Overlay } from '@shared/types'
import { effectiveFadeDurations, isAudioEnabledOverlay } from '@shared/audio-envelope'
import { isNarrationSubtitle } from '../model/narration-subtitles'

function textOverlayTitle(overlay: Extract<Overlay, { type: 'text' }>): string {
  const animation = overlay.animation ?? 'none'
  return animation === 'none'
    ? overlay.name
    : `${overlay.name} · ${animation[0]?.toUpperCase()}${animation.slice(1)}`
}

function fadeTitle(overlay: Extract<Overlay, { type: 'audio' | 'video' }>): string | null {
  const fadeIn = overlay.fadeIn ?? 0
  const fadeOut = overlay.fadeOut ?? 0
  return fadeIn > 0 || fadeOut > 0 ? `Fade ${fadeIn}s / ${fadeOut}s` : null
}

function duckTitle(overlay: Extract<Overlay, { type: 'audio' | 'video' }>): string | null {
  if (!overlay.duckGameAudio) return null
  return `lowers game sound to ${Math.round((overlay.gameAudioLevel ?? 0.3) * 100)}%`
}

function overlayTitle(overlay: Overlay): string {
  if (overlay.type === 'text') return textOverlayTitle(overlay)
  if (!isAudioEnabledOverlay(overlay)) return overlay.name
  const details = [fadeTitle(overlay), duckTitle(overlay)].filter((detail): detail is string => detail !== null)
  return details.length > 0 ? `${overlay.name} · ${details.join(' · ')}` : overlay.name
}

function AudioTimelineFeedback({ overlay }: { overlay: Overlay }): React.JSX.Element | null {
  if (!isAudioEnabledOverlay(overlay)) return null
  const fades = effectiveFadeDurations(overlay.duration, overlay.fadeIn, overlay.fadeOut)
  const width = (fade: number): string => `${Math.min(35, fade / overlay.duration * 100)}%`
  return <>
    {fades.fadeIn > 0 && <span className="overlay-fade overlay-fade-in" style={{ width: width(fades.fadeIn) }} />}
    {fades.fadeOut > 0 && <span className="overlay-fade overlay-fade-out" style={{ width: width(fades.fadeOut) }} />}
    {overlay.duckGameAudio && <span className="game-sound-badge" aria-hidden="true">↓</span>}
  </>
}

function isAvatarOverlay(overlay: Overlay): boolean {
  return overlay.type === 'avatar'
}

function isNarrationOverlay(overlay: Overlay): boolean {
  return overlay.type === 'audio' && Boolean(overlay.narration)
}

interface TimelineOverlayLanesProps {
  overlays: Overlay[]
  selectedOverlayId: string | null
  duration: number
  onSelectOverlay: (id: string) => void
  onOverlayChange: (id: string, patch: Partial<Overlay>) => void
  onOverlayGestureStart: () => void
  onOverlayGestureEnd: () => void
  onOverlayGestureCancel: () => void
}

function OverlayButton({
  overlay, selected, duration, onSelectOverlay, onOverlayChange,
  onOverlayGestureStart, onOverlayGestureEnd, onOverlayGestureCancel
}: Omit<TimelineOverlayLanesProps, 'overlays' | 'selectedOverlayId'> & {
  overlay: Overlay
  selected: boolean
}): React.JSX.Element {
  return (
    <button
      key={overlay.id}
      type="button"
      className={`timeline-overlay ${selected ? 'selected' : ''}`}
      data-type={overlay.type}
      data-ducking={isAudioEnabledOverlay(overlay) && overlay.duckGameAudio ? 'true' : undefined}
      aria-pressed={selected}
      style={{
        left: `${duration > 0 ? (overlay.start / duration) * 100 : 0}%`,
        width: `${Math.max(0.5, duration > 0 ? (overlay.duration / duration) * 100 : 0)}%`
      }}
      onClick={(event) => {
        event.stopPropagation()
        onSelectOverlay(overlay.id)
      }}
      onPointerDown={(event) => {
        event.stopPropagation()
        onSelectOverlay(overlay.id)
        // Re-voice and Avatar are span-bound to the timeline, not draggable in time.
        if (isAvatarOverlay(overlay) || isNarrationOverlay(overlay)) return
        const startX = event.clientX
        const originalStart = overlay.start
        const track = event.currentTarget.closest('.timeline')
        if (!track) return
        const rectangle = track.getBoundingClientRect()
        if (rectangle.width <= 0) return
        onOverlayGestureStart()
        const move = (moveEvent: PointerEvent): void => {
          const delta = (moveEvent.clientX - startX) / rectangle.width * duration
          onOverlayChange(overlay.id, { start: Math.max(0, Math.min(duration - overlay.duration, originalStart + delta)) })
        }
        const cleanup = (): void => {
          window.removeEventListener('pointermove', move)
          window.removeEventListener('pointerup', up)
          window.removeEventListener('pointercancel', cancel)
        }
        const up = (): void => {
          cleanup()
          onOverlayGestureEnd()
        }
        const cancel = (): void => {
          cleanup()
          onOverlayGestureCancel()
        }
        window.addEventListener('pointermove', move)
        window.addEventListener('pointerup', up)
        window.addEventListener('pointercancel', cancel)
      }}
      title={overlayTitle(overlay)}
    >
      <AudioTimelineFeedback overlay={overlay} />
      <span className="timeline-overlay-label">{overlay.name}</span>
    </button>
  )
}

/** Splits regular overlays, Cat Avatar spans, and Re-voice spans into non-overlapping lanes. */
export function TimelineOverlayLanes(props: TimelineOverlayLanesProps): React.JSX.Element {
  const visible = props.overlays.filter((overlay) => !isNarrationSubtitle(overlay))
  const regular = visible.filter((overlay) => !isAvatarOverlay(overlay) && !isNarrationOverlay(overlay))
  const avatars = visible.filter(isAvatarOverlay)
  const narrations = visible.filter(isNarrationOverlay)
  const renderList = (items: Overlay[]): React.JSX.Element[] => items.map((overlay) => (
    <OverlayButton
      key={overlay.id}
      overlay={overlay}
      selected={props.selectedOverlayId === overlay.id}
      duration={props.duration}
      onSelectOverlay={props.onSelectOverlay}
      onOverlayChange={props.onOverlayChange}
      onOverlayGestureStart={props.onOverlayGestureStart}
      onOverlayGestureEnd={props.onOverlayGestureEnd}
      onOverlayGestureCancel={props.onOverlayGestureCancel}
    />
  ))
  return <>
    {regular.length > 0 && <div className="overlay-track" role="group" aria-label="Overlay lane">{renderList(regular)}</div>}
    {avatars.length > 0 && <div className="span-track avatar-track" role="group" aria-label="Avatar lane">{renderList(avatars)}</div>}
    {narrations.length > 0 && <div className="span-track narration-track" role="group" aria-label="Re-voice lane">{renderList(narrations)}</div>}
  </>
}
