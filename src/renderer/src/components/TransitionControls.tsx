import { useEffect, useRef, useState } from 'react'
import { transitionEffects, type EditSession, type InsertTransitions, type ProjectCanvas, type TransitionEffect, type VideoTransition } from '@shared/types'
import { deletionRange, isFreezeSegment, positionAtOutputTime, timelineDuration } from '../model/timeline'
import { effectiveEndTransitionDuration, findVideoEndTransition, type VideoEndPosition } from '../model/video-range-transition'
import { TransitionEffectPreview } from './TransitionEffectPreview'

interface TransitionOption {
  value: TransitionEffect | 'none'
  label: string
}

const transitionOptions: TransitionOption[] = [
  { value: 'none', label: 'None' },
  { value: 'fade', label: 'Fade' },
  { value: 'dissolve', label: 'Soft dissolve' },
  { value: 'fadewhite', label: 'Flash white' },
  { value: 'fadeblack', label: 'Dip to black' },
  { value: 'glitch', label: 'RGB Glitch' },
  { value: 'cyberglitch', label: 'Cyberpunk glitch' },
  { value: 'cyberscan', label: 'Cyber laser scan' },
  { value: 'holowipe', label: 'Hologram dissolve' },
  { value: 'datamosh', label: 'Neon warp' },
  { value: 'straydigitize', label: 'Stray B-12 Digitize' },
  { value: 'straydefluxor', label: 'Stray Defluxor UV' },
  { value: 'strayneon', label: 'Stray Slums Neon' },
  { value: 'straysentinel', label: 'Stray Sentinel Sweep' },
  { value: 'matrix', label: 'Matrix rain' },
  { value: 'pullout', label: 'Pull out' },
  { value: 'zoomin', label: 'Zoom in' },
  { value: 'vortex', label: 'Vortex swirl' },
  { value: 'ripple', label: 'Liquid ripple' },
  { value: 'shockwave', label: 'Shockwave ring' },
  { value: 'hexshatter', label: 'Block shatter' },
  { value: 'nyancat', label: 'Nyan Cat rainbow' },
  { value: 'catlaser', label: 'Cat laser eyes' },
  { value: 'catclaw', label: 'Cat claw swipe' },
  { value: 'cateye', label: 'Cat eye' },
  { value: 'catpaw', label: 'Cat paw stamp' },
  { value: 'cathead', label: 'Neon cat' },
  { value: 'catpounce', label: 'Cat pounce' },
  { value: 'wipeleft', label: 'Wipe left' },
  { value: 'wiperight', label: 'Wipe right' },
  { value: 'slideleft', label: 'Slide left' },
  { value: 'slideright', label: 'Slide right' },
  { value: 'slideup', label: 'Slide up' },
  { value: 'diagtl', label: 'Diagonal slash' },
  { value: 'radial', label: 'Clock wipe' },
  { value: 'circleopen', label: 'Circle reveal' },
  { value: 'vertopen', label: 'Curtain open' },
  { value: 'horzopen', label: 'Cinema open' },
  { value: 'squeezeh', label: 'Squeeze horizontal' },
  { value: 'squeezev', label: 'Squeeze vertical' },
  { value: 'pixelize', label: 'Pixelate' },
  { value: 'spin', label: 'Spin' },
  { value: 'hblur', label: 'Blur' }
]

const cutDurations = [0.35, 0.5, 0.65, 1, 1.5, 2, 3, 4, 5] as const

function transitionLabel(effect: TransitionEffect | 'none'): string {
  return transitionOptions.find((option) => option.value === effect)?.label ?? effect
}

/**
 * Custom dropdown list anchored to a real `<select>` so hovering or arrow-keying
 * options while the menu is open immediately drives the live transition preview
 * before the user commits a choice (native OS `<select>` popups hide hover events).
 */
function TransitionCombobox({
  label,
  value,
  options,
  active,
  disabled = false,
  onChange,
  onHighlight
}: {
  label: string
  value: TransitionEffect | 'none'
  options: readonly TransitionOption[]
  active: boolean
  disabled?: boolean
  onChange: (effect: TransitionEffect | 'none') => void
  onHighlight: (effect: TransitionEffect | 'none' | null) => void
}): React.JSX.Element {
  const [open, setOpen] = useState(false)
  const [highlighted, setHighlighted] = useState<TransitionEffect | 'none'>(value)
  const containerRef = useRef<HTMLDivElement>(null)
  const highlightedRef = useRef<HTMLLIElement>(null)
  const onHighlightRef = useRef(onHighlight)
  useEffect(() => { onHighlightRef.current = onHighlight }, [onHighlight])

  const close = (): void => {
    setOpen(false)
    onHighlightRef.current(null)
  }

  const openMenu = (initial: TransitionEffect | 'none' = value): void => {
    if (disabled) return
    setHighlighted(initial)
    setOpen(true)
    onHighlightRef.current(initial)
  }

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: MouseEvent): void => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false)
        onHighlightRef.current(null)
      }
    }
    document.addEventListener('mousedown', onPointerDown)
    return () => document.removeEventListener('mousedown', onPointerDown)
  }, [open])

  useEffect(() => {
    const item = highlightedRef.current
    if (open && item && typeof item.scrollIntoView === 'function') item.scrollIntoView({ block: 'nearest' })
  }, [open, highlighted])

  const moveHighlight = (delta: number): void => {
    if (disabled) return
    const base = open ? highlighted : value
    const index = Math.max(0, options.findIndex((option) => option.value === base))
    const next = options[(index + delta + options.length) % options.length]
    if (!next) return
    if (!open) openMenu(next.value)
    else {
      setHighlighted(next.value)
      onHighlightRef.current(next.value)
    }
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLSelectElement>): void => {
    if (disabled) return
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      close()
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault()
      moveHighlight(event.key === 'ArrowDown' ? 1 : -1)
    } else if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault()
      if (open) {
        onChange(highlighted)
        close()
      } else {
        openMenu()
      }
    }
  }

  return (
    <div ref={containerRef} className="transition-combobox">
      <label className={`stacked-control${active ? ' active-preview' : ''}`}>
        <span>{label}</span>
        <select
          disabled={disabled}
          value={value}
          aria-expanded={open}
          onBlur={close}
          onMouseDown={(event) => {
            if (disabled) return
            event.preventDefault()
            event.currentTarget.focus()
            if (open) close()
            else openMenu()
          }}
          onKeyDown={handleKeyDown}
          onChange={(event) => {
            const next = event.target.value as TransitionEffect | 'none'
            onChange(next)
            setHighlighted(next)
            close()
          }}
        >
          {options.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
        </select>
      </label>
      {open && !disabled && (
        <ul
          className="transition-listbox"
          role="listbox"
          aria-label={`${label} options`}
          onMouseDown={(event) => {
            // Keep focus on the combobox while dragging the listbox scrollbar.
            event.preventDefault()
          }}
        >
          {options.map((option) => (
            <li
              key={option.value}
              ref={option.value === highlighted ? highlightedRef : undefined}
              role="option"
              aria-selected={option.value === value}
              className={`transition-option${option.value === highlighted ? ' highlighted' : ''}${option.value === value ? ' selected' : ''}`}
              onMouseEnter={() => {
                setHighlighted(option.value)
                onHighlightRef.current(option.value)
              }}
              onMouseDown={(event) => {
                event.preventDefault()
                onChange(option.value)
                close()
              }}
            >
              {option.label}
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}

export function VideoTransitionOptions({ session, onBack, onVideoTransition }: {
  session: EditSession
  onBack: () => void
  onVideoTransition?: (position: VideoEndPosition, transition?: VideoTransition) => void
}): React.JSX.Element {
  const total = timelineDuration(session.segments)
  const initialPosition: VideoEndPosition = total > 0.001 && session.playhead > total / 2 ? 'end' : 'start'
  const [position, setPosition] = useState<VideoEndPosition>(initialPosition)
  const existing = findVideoEndTransition(session.videoTransitions, total, position)
  const savedKey = `${position}:${existing?.effect ?? ''}:${existing ? existing.duration.toFixed(4) : ''}`
  const [syncedKey, setSyncedKey] = useState(savedKey)
  const [effect, setEffect] = useState<TransitionEffect | 'none'>(existing?.effect ?? 'fade')
  const [hoveredEffect, setHoveredEffect] = useState<TransitionEffect | 'none' | null>(null)
  const [duration, setDuration] = useState<number>(existing?.duration ?? 1)
  if (syncedKey !== savedKey) {
    setSyncedKey(savedKey)
    setEffect(existing?.effect ?? 'fade')
    setDuration(existing?.duration ?? 1)
  }
  const effectiveDuration = effect === 'none'
    ? 0
    : effectiveEndTransitionDuration(session.videoTransitions, total, position, duration)
  const durationChoices = cutDurations.includes(duration as (typeof cutDurations)[number])
    ? cutDurations
    : [...cutDurations, duration].sort((a, b) => a - b)
  const previewEffect = hoveredEffect ?? 'none'
  const direction = position === 'start' ? 'in' : 'out'
  const edgeLabel = position === 'start' ? 'Intro' : 'Outro'
  const actionLabel = effect === 'none'
    ? (position === 'start' ? 'Remove intro' : 'Remove outro')
    : (position === 'start' ? 'Apply intro' : 'Apply outro')
  const cannotApply = effect === 'none' ? !existing : effectiveDuration < 0.05
  return (
    <section className="asset-panel floating-preview-menu">
      <div className="effect-menu floating-preview-body">
        <div className="panel-heading"><button onClick={onBack}>← Back</button><strong>Intro / Outro</strong></div>
        <p className="empty-note">Transitions from black at the start or to black at the end of the video (Blur softens the image without black).</p>
        <label className="stacked-control">
          <span>Where</span>
          <select value={position} onChange={(event) => setPosition(event.target.value as VideoEndPosition)}>
            <option value="start">Start of video (Intro)</option>
            <option value="end">End of video (Outro)</option>
          </select>
        </label>
        <TransitionCombobox
          label="Effect"
          value={effect}
          options={transitionOptions}
          active={previewEffect !== 'none'}
          onChange={setEffect}
          onHighlight={setHoveredEffect}
        />
        <label className="stacked-control">
          <span>Duration</span>
          <select
            disabled={effect === 'none'}
            value={duration}
            onChange={(event) => setDuration(Number(event.target.value))}
          >
            {durationChoices.map((value) => {
              const display = Number(value.toFixed(2))
              return <option key={value} value={value}>{display === 1 ? '1 second' : `${display} seconds`}</option>
            })}
          </select>
        </label>
        {effect !== 'none' && effectiveDuration < 0.05 && (
          <p className="transition-boundary-note">Video is too short to fit this transition.</p>
        )}
        {effect !== 'none' && effectiveDuration >= 0.05 && effectiveDuration < duration - 0.01 && (
          <p className="transition-boundary-note">Fits {Number(effectiveDuration.toFixed(2))}s on this video.</p>
        )}
        <button
          className="wide-button"
          disabled={cannotApply}
          onClick={() => onVideoTransition?.(position, effect === 'none' ? undefined : { effect, duration })}
        >
          {actionLabel}
        </button>
      </div>
      <TransitionEffectPreview
        effect={previewEffect}
        label={`${transitionLabel(previewEffect)} (${edgeLabel})`}
        mode="range"
        direction={direction}
        duration={effectiveDuration || duration}
        canvas={session.canvas}
      />
    </section>
  )
}

function randomTransitionEffect(random: () => number = Math.random): TransitionEffect {
  const index = Math.min(transitionEffects.length - 1, Math.max(0, Math.floor(random() * transitionEffects.length)))
  return transitionEffects[index] ?? 'fade'
}

export function RemoveMarkedOptions({ session, onBack, onRemoveMarked }: {
  session: EditSession
  onBack: () => void
  onRemoveMarked: (cutTransition: VideoTransition | null) => void
}): React.JSX.Element {
  const total = timelineDuration(session.segments)
  const range = deletionRange(session)
  const [effect, setEffect] = useState<TransitionEffect | 'none'>(() => randomTransitionEffect())
  const [hoveredEffect, setHoveredEffect] = useState<TransitionEffect | 'none' | null>(null)
  const [duration, setDuration] = useState(0.5)
  const removedDuration = range ? Math.max(0, range[1] - range[0]) : 0
  const leftPos = range && range[0] > 0.0001 ? positionAtOutputTime(session.segments, Math.max(0, range[0] - 0.0001)) : null
  const rightPos = range && range[1] < total - 0.0001 ? positionAtOutputTime(session.segments, Math.min(total, range[1] + 0.0001)) : null
  const joinsTwoParts = Boolean(
    leftPos && rightPos && !isFreezeSegment(leftPos.segment) && !isFreezeSegment(rightPos.segment)
  )
  const previewEffect = hoveredEffect ?? 'none'
  return (
    <section className="asset-panel floating-preview-menu">
      <div className="effect-menu floating-preview-body">
        <div className="panel-heading"><button onClick={onBack}>← Back</button><strong>Remove</strong></div>
        <p className="empty-note">{range ? `Removes ${removedDuration.toFixed(2)} seconds cleanly without reusing deleted frames.` : 'Mark a section on the timeline first.'}</p>
        <TransitionCombobox
          label="Join transition"
          value={effect}
          options={transitionOptions}
          active={previewEffect !== 'none'}
          disabled={!joinsTwoParts}
          onChange={setEffect}
          onHighlight={setHoveredEffect}
        />
        {range && !joinsTwoParts && <p className="transition-boundary-note">No two video clips meet at this cut — join transition is unavailable.</p>}
        <label className="stacked-control">
          <span>Transition duration</span>
          <select
            disabled={effect === 'none' || !joinsTwoParts}
            value={duration}
            onChange={(event) => setDuration(Number(event.target.value))}
          >
            {cutDurations.map((value) => (
              <option key={value} value={value}>{value === 1 ? '1 second' : `${value} seconds`}</option>
            ))}
          </select>
        </label>
        <button
          className="wide-button danger"
          disabled={!range || removedDuration <= 0.0001}
          onClick={() => onRemoveMarked(effect === 'none' || !joinsTwoParts ? null : { effect, duration })}
        >
          Remove marked
        </button>
      </div>
      <TransitionEffectPreview
        effect={previewEffect}
        label={`${transitionLabel(previewEffect)} · Cut join`}
        mode="clip"
        fromLabel="Before cut"
        toLabel="After cut"
        duration={duration}
        canvas={session.canvas}
      />
    </section>
  )
}

export function InsertVideoPanel({ canvas, playhead, totalDuration, segments, onBack, onInsert }: {
  canvas?: Pick<ProjectCanvas, 'width' | 'height'>
  playhead?: number
  totalDuration?: number
  segments?: EditSession['segments']
  onBack: () => void
  onInsert: (transitions: InsertTransitions) => void
}): React.JSX.Element {
  const [into, setInto] = useState<TransitionEffect | 'none'>('none')
  const [back, setBack] = useState<TransitionEffect | 'none'>('none')
  const [hovered, setHovered] = useState<{ slot: 'into' | 'back'; effect: TransitionEffect | 'none' } | null>(null)
  const [duration, setDuration] = useState(2)
  const atStart = playhead !== undefined && playhead <= 0.0001
  const atEnd = playhead !== undefined && totalDuration !== undefined && totalDuration > 0.0001 && playhead >= totalDuration - 0.0001
  const nextPosition = segments && playhead !== undefined && !atEnd
    ? positionAtOutputTime(segments, playhead + 0.0002)
    : null
  const nextIsFreeze = Boolean(nextPosition && isFreezeSegment(nextPosition.segment))
  const effectiveInto = atStart ? 'none' : into
  const effectiveBack = atEnd || nextIsFreeze ? 'none' : back
  const transitionsEnabled = effectiveInto !== 'none' || effectiveBack !== 'none'
  // Show floating preview only while a transition dropdown is open; selecting closes it.
  const previewSlot: 'into' | 'back' = hovered?.slot ?? 'into'
  const previewEffect: TransitionEffect | 'none' = hovered?.effect ?? 'none'

  const selectVideo = (): void => {
    onInsert({
      ...(effectiveInto === 'none' ? {} : { into: { effect: effectiveInto, duration } }),
      ...(effectiveBack === 'none' ? {} : { back: { effect: effectiveBack, duration } })
    })
  }

  return (
    <section className="asset-panel floating-preview-menu">
      <div className="insert-menu floating-preview-body">
        <div className="panel-heading">
          <button onClick={onBack}>← Back</button>
          <strong>Insert video</strong>
        </div>
        <p className="empty-note">Choose optional transitions for both sides of the inserted clip.</p>
        <TransitionCombobox
          label="Into inserted video"
          value={effectiveInto}
          options={transitionOptions}
          active={previewEffect !== 'none' && previewSlot === 'into'}
          disabled={atStart}
          onChange={setInto}
          onHighlight={(effect) => setHovered(effect === null ? null : { slot: 'into', effect })}
        />
        {atStart && <p className="transition-boundary-note">Playhead is at 00:00 — Into transition needs video before the playhead. Move the playhead forward, or use Back to timeline.</p>}
        <TransitionCombobox
          label="Back to timeline"
          value={effectiveBack}
          options={transitionOptions}
          active={previewEffect !== 'none' && previewSlot === 'back'}
          disabled={atEnd || nextIsFreeze}
          onChange={setBack}
          onHighlight={(effect) => setHovered(effect === null ? null : { slot: 'back', effect })}
        />
        {atEnd && <p className="transition-boundary-note">Playhead is at the end — Back to timeline needs video after the playhead.</p>}
        {!atEnd && nextIsFreeze && <p className="transition-boundary-note">Back to timeline transitions cannot enter a freeze frame.</p>}
        <label className="stacked-control">
          <span>Transition duration</span>
          <select
            disabled={!transitionsEnabled}
            value={duration}
            onChange={(event) => setDuration(Number(event.target.value))}
          >
            {cutDurations.map((value) => (
              <option key={value} value={value}>{value === 1 ? '1 second' : `${value} seconds`}</option>
            ))}
          </select>
        </label>
        <button className="wide-button select-video-button" onClick={selectVideo}>Select video</button>
      </div>
      <TransitionEffectPreview
        effect={previewEffect}
        label={`${transitionLabel(previewEffect)} · ${previewSlot === 'into' ? 'Into inserted' : 'Back to timeline'}`}
        mode="clip"
        fromLabel={previewSlot === 'into' ? 'Timeline' : 'Inserted'}
        toLabel={previewSlot === 'into' ? 'Inserted' : 'Timeline'}
        swapScenes={previewSlot === 'back'}
        duration={duration}
        canvas={canvas}
      />
    </section>
  )
}
