import { narrationSubtitleVisible } from '../model/narration-subtitles'
import { useEffect, useMemo, useRef, useState } from 'react'
import type { EditSession, FocusZoomEffect, Overlay, ProjectCanvas } from '@shared/types'
import { overlayFit } from '@shared/overlay-fit'
import {
  clamp,
  deletionRange,
  formatTime,
  isSourceTimedOverlay,
  isFreezeSegment,
  overlayAtTime,
  overlaySourceTime,
  positionAtOutputTime,
  sourceForSegment,
  segmentOutputDuration,
  timelineDuration
} from '../model/timeline'
import { transitionPreviewAtOutputTime } from '../model/transitions'
import { focusCameraTransformAtTime } from '../model/focus-zoom'
import { waveformPath } from '../model/waveform'
import { OutgoingTransitionVideo, TransitionOverlayCanvas } from './TransitionPreview'
import { replayRanges } from '../model/replay'
import { useMediaUrl } from './useMediaUrl'
import { overlayAnimationStyle } from './overlay-animation'
import { activeComplexRangeTransitionAtTime, videoRangeStyleAtTime } from '../model/video-range-transition'
import { isShortCanvas, shortFramePositionAtTime } from '@shared/short-frame'
import { FocusZoomCircle } from './FocusZoomCircle'
import { TimelineOverlayLanes } from './TimelineOverlays'

interface TimelineProps {
  session: EditSession
  zoom: number
  onZoom: (zoom: number) => void
  onSeek: (time: number) => void
  onNudgeFrame?: (direction: 'left' | 'right') => void
  onSelectOverlay: (id: string) => void
  selectedFaceBlurId: string | null
  onSelectFaceBlur: (id: string) => void
  onSelectFocusZoom?: (effect: FocusZoomEffect) => void
  onSelectSpeed?: (segmentStart: number, segmentDuration: number) => void
  onOverlayChange: (id: string, patch: Partial<Overlay>) => void
  onOverlayGestureStart: () => void
  onOverlayGestureEnd: () => void
  onOverlayGestureCancel: () => void
}

// Roughly one waveform point per two pixels, apportioned across cut segments.
const WAVEFORM_POINTS_PER_TIMELINE = 500

function percentage(value: number, duration: number): number {
  return duration > 0 ? value / duration * 100 : 0
}

function handleTimelineWheel(event: WheelEvent, target: HTMLDivElement, zoom: number, onZoom: (zoom: number) => void): void {
  if (event.ctrlKey || event.metaKey) {
    if (event.deltaY === 0) return
    event.preventDefault()
    onZoom(clamp(zoom + (event.deltaY < 0 ? 0.25 : -0.25), 1, 8))
    return
  }
  if (zoom <= 1) return
  const delta = event.deltaX || event.deltaY
  if (delta === 0) return
  event.preventDefault()
  const maximum = Math.max(0, target.scrollWidth - target.clientWidth)
  target.scrollLeft = Math.max(0, Math.min(maximum, target.scrollLeft + delta))
}

interface HoverPreview {
  outputTime: number
  sourceTime: number
  path: string
  name: string
  frameWidth: number
  frameHeight: number
  popupWidth: number
  popupHeight: number
  left: number
  top: number
}

function previewFrameSize(canvas: EditSession['canvas']): Pick<HoverPreview, 'frameWidth' | 'frameHeight' | 'popupWidth' | 'popupHeight'> {
  const scale = Math.min(186 / Math.max(1, canvas.width), 186 / Math.max(1, canvas.height))
  const frameWidth = Math.max(1, Math.round(canvas.width * scale))
  const frameHeight = Math.max(1, Math.round(canvas.height * scale))
  return { frameWidth, frameHeight, popupWidth: frameWidth + 12, popupHeight: frameHeight + 30 }
}

function previewPosition(event: React.PointerEvent, width: number, height: number): { left: number; top: number } {
  const left = Math.max(8, Math.min(window.innerWidth - width - 8, event.clientX + 14))
  const preferredTop = event.clientY > height + 8 ? event.clientY - height - 8 : event.clientY + 18
  const top = Math.max(8, Math.min(window.innerHeight - height - 8, preferredTop))
  return { left, top }
}

function isHoverPointer(event: React.PointerEvent): boolean {
  return event.pointerType === 'mouse' && event.buttons === 0
}

function previewSourceAtTime(session: EditSession, outputTime: number): {
  position: NonNullable<ReturnType<typeof positionAtOutputTime>>
  source: NonNullable<ReturnType<typeof sourceForSegment>>
} | null {
  const position = positionAtOutputTime(session.segments, outputTime)
  if (!position) return null
  const source = sourceForSegment(session, position.segment)
  return source?.playbackPath ? { position, source } : null
}

function overlayPath(overlay: Exclude<Overlay, { type: 'audio' }>): string {
  if (overlay.type === 'text') return ''
  return overlay.type === 'gif' ? overlay.playbackPath ?? overlay.path : overlay.path
}

function imageSource(overlay: Extract<Overlay, { type: 'image' }>, url: string): string {
  return overlay.renderedImageDataUrl ?? url
}

function overlayStyle(overlay: Exclude<Overlay, { type: 'audio' }>, frameHeight: number): React.CSSProperties {
  return {
    left: `${overlay.x * 100}%`,
    top: `${overlay.y * 100}%`,
    width: `${overlay.width * 100}%`,
    height: `${overlay.height * 100}%`,
    opacity: overlay.opacity,
    zIndex: overlay.zIndex,
    ...(overlay.type === 'text'
      ? {
          color: overlay.color,
          fontFamily: overlay.fontFamily,
          fontSize: `${Math.max(1, frameHeight * overlay.fontSize / 100)}px`,
          fontWeight: 700,
          lineHeight: 1.05,
          textAlign: overlay.align,
          WebkitTextStroke: `${overlay.outlineWidth * Math.max(1, frameHeight / 720)}px ${overlay.outlineColor}`,
          textShadow: overlay.shadow ? '0 2px 4px #000' : 'none'
        }
      : {})
  }
}

function useVideoSeek(
  mediaRef: React.RefObject<HTMLVideoElement | null>,
  sourceTime: number,
  sourceKey: string,
  enabled = true
): void {
  useEffect(() => {
    const media = mediaRef.current
    if (!media || !sourceKey || !enabled) return
    const seek = (): void => { media.currentTime = sourceTime }
    if (media.readyState >= 1) seek()
    else {
      media.addEventListener('loadedmetadata', seek, { once: true })
      return () => media.removeEventListener('loadedmetadata', seek)
    }
  }, [enabled, mediaRef, sourceKey, sourceTime])
}

function TimelineOverlay({ overlay, outputTime, frameHeight, canvas }: {
  canvas: ProjectCanvas
  overlay: Exclude<Overlay, { type: 'audio' }>
  outputTime: number
  frameHeight: number
}): React.JSX.Element {
  const mediaRef = useRef<HTMLVideoElement>(null)
  const url = useMediaUrl(overlayPath(overlay))
  const sourceTime = isSourceTimedOverlay(overlay) ? overlaySourceTime(overlay, outputTime) : 0
  useVideoSeek(mediaRef, sourceTime, url, isSourceTimedOverlay(overlay))

  const style = overlayStyle(overlay, frameHeight)
  if (overlay.type === 'text') {
    return <div className="timeline-hover-overlay" style={style} aria-label={overlay.name}>
      <div className="timeline-hover-text timeline-hover-text-animation" style={overlayAnimationStyle(overlay, outputTime)}>{overlay.text}</div>
    </div>
  }
  if (overlay.type === 'image' || overlay.type === 'avatar') {
    const src = overlay.type === 'image' ? imageSource(overlay, url) : url
    return <div className="timeline-hover-overlay" style={style} aria-label={overlay.name}><img src={src || undefined} alt="" style={overlayAnimationStyle(overlay, outputTime)} /></div>
  }
  return (
    <div className="timeline-hover-overlay" style={style} aria-label={overlay.name}>
      <video ref={mediaRef} src={url || undefined} style={{ objectFit: overlayFit(overlay, canvas), ...overlayAnimationStyle(overlay, outputTime) }} muted playsInline preload="auto" />
    </div>
  )
}

function TimelineHoverFrame({ session, preview }: { session: EditSession; preview: HoverPreview }): React.JSX.Element {
  const previewVideo = useRef<HTMLVideoElement>(null)
  const outgoingVideo = useRef<HTMLVideoElement>(null)
  const transitionPreview = transitionPreviewAtOutputTime(session, preview.outputTime)
  const overlays = session.overlays
    .filter((overlay): overlay is Exclude<Overlay, { type: 'audio' }> => overlay.type !== 'audio' && overlayAtTime(overlay, preview.outputTime) && narrationSubtitleVisible(overlay, session.overlays))
    .sort((left, right) => left.zIndex - right.zIndex)
  const focusTransform = focusCameraTransformAtTime(session.focusZooms, preview.outputTime)
  const rangeTransition = activeComplexRangeTransitionAtTime(session.videoTransitions ?? [], preview.outputTime, session.canvas)
  const rangeStyle = videoRangeStyleAtTime(session.videoTransitions ?? [], preview.outputTime, session.canvas)
  const shortPosition = isShortCanvas(session.canvas)
    ? shortFramePositionAtTime(session.shortFramePoints ?? [], preview.outputTime, session.canvas.shortFramePosition)
    : 0.5

  useVideoSeek(previewVideo, preview.sourceTime, preview.path)

  return (
    <div
      className="timeline-hover-frame"
      style={{ width: preview.frameWidth, height: preview.frameHeight }}
      aria-label={`Frame at ${formatTime(preview.outputTime, session.canvas.fps)}`}
    >
      <div className="timeline-hover-camera" style={{ transform: focusTransform }}>
        <OutgoingTransitionVideo preview={transitionPreview} fit={session.canvas.fit} objectPosition={`${shortPosition * 100}% 50%`} mediaRef={outgoingVideo} />
        <video
          ref={previewVideo}
          crossOrigin="anonymous"
          src={preview.path}
          muted
          preload="auto"
          playsInline
          style={{ objectFit: session.canvas.fit, objectPosition: `${shortPosition * 100}% 50%`, ...rangeStyle, ...transitionPreview?.styles.current }}
          data-transition={transitionPreview?.active.effect}
        />
        <TransitionOverlayCanvas
          preview={transitionPreview}
          rangeTransition={rangeTransition}
          canvas={session.canvas}
          outgoingVideoRef={outgoingVideo}
          incomingVideoRef={previewVideo}
          fit={session.canvas.fit}
          shortPosition={isShortCanvas(session.canvas) ? shortPosition : undefined}
        />
      </div>
      <FocusZoomCircle effects={session.focusZooms} outputTime={preview.outputTime} canvas={session.canvas} />
      {overlays.map((overlay) => <TimelineOverlay key={overlay.id} canvas={session.canvas} overlay={overlay} outputTime={preview.outputTime} frameHeight={preview.frameHeight} />)}
    </div>
  )
}

function segmentTitle(segment: EditSession['segments'][number], name: string): string {
  const rate = isFreezeSegment(segment) ? null : speedLabel(segment.playbackRate)
  const replay = segment.replayGroupId ? (rate ? ` · Replay ${rate}` : ' · Replay') : ''
  if (isFreezeSegment(segment) || !segment.transition) return `${name}${replay}`
  return `${name}${replay} · ${segment.transition.effect} ${segment.transition.duration}s`
}

function speedLabel(speed: import('@shared/types').VideoSpeed | undefined): string | null {
  if (!speed || speed === 1) return null
  return speed === 0.25 ? '¼×' : speed === 0.5 ? '½×' : `${speed}×`
}

function TimelineSegmentVisual({ session, segment, sampleCount }: { session: EditSession; segment: EditSession['segments'][number]; sampleCount: number }): React.JSX.Element {
  const source = sourceForSegment(session, segment)
  const path = useMemo(() => isFreezeSegment(segment) ? '' : waveformPath(
    source?.waveform ?? [], segment.sourceStart, segment.sourceEnd, source?.metadata.duration ?? 0, sampleCount
  ), [sampleCount, segment, source])
  return isFreezeSegment(segment)
    ? <span className="freeze-badge">❄ {segment.duration}s</span>
    : <svg className="waveform" viewBox="0 0 100 40" preserveAspectRatio="none" aria-label="Audio waveform"><path d={path} /></svg>
}

function SpeedBadge({ segment, segmentStart, segmentDuration, onSelectSpeed }: {
  segment: EditSession['segments'][number]
  segmentStart: number
  segmentDuration: number
  onSelectSpeed?: (start: number, duration: number) => void
}): React.JSX.Element | null {
  const speed = speedLabel(isFreezeSegment(segment) ? undefined : segment.playbackRate)
  if (!speed) return null
  return (
    <button
      type="button"
      className="speed-badge"
      title={`Edit speed ${speed}`}
      aria-label={`Edit speed ${speed}`}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={(event) => {
        event.stopPropagation()
        onSelectSpeed?.(segmentStart, segmentDuration)
      }}
    >
      {speed}
    </button>
  )
}

function TimelineSegmentContent({ session, segment, sampleCount, segmentStart, segmentDuration, onSelectSpeed }: {
  session: EditSession
  segment: EditSession['segments'][number]
  sampleCount: number
  segmentStart: number
  segmentDuration: number
  onSelectSpeed?: (start: number, duration: number) => void
}): React.JSX.Element {
  return <>
    <TimelineSegmentVisual session={session} segment={segment} sampleCount={sampleCount} />
    <SpeedBadge segment={segment} segmentStart={segmentStart} segmentDuration={segmentDuration} onSelectSpeed={onSelectSpeed} />
  </>
}

function TimelineVideoSegment({ session, segment, duration, zoom, segmentStart, onSelectSpeed }: {
  session: EditSession
  segment: EditSession['segments'][number]
  duration: number
  zoom: number
  segmentStart: number
  onSelectSpeed?: (start: number, duration: number) => void
}): React.JSX.Element {
  const source = sourceForSegment(session, segment)
  const segDuration = segmentOutputDuration(segment)
  const sampleCount = Math.max(2, Math.ceil(WAVEFORM_POINTS_PER_TIMELINE * zoom * (duration > 0 ? segDuration / duration : 0)))
  return <div
    className={`source-segment ${isFreezeSegment(segment) ? 'freeze-segment' : ''}`}
    data-transition={isFreezeSegment(segment) ? undefined : segment.transition?.effect}
    style={{ width: `${percentage(segDuration, duration)}%` }}
    title={segmentTitle(segment, source?.metadata.name ?? 'Video')}
  >
    <TimelineSegmentContent session={session} segment={segment} sampleCount={sampleCount} segmentStart={segmentStart} segmentDuration={segDuration} onSelectSpeed={onSelectSpeed} />
  </div>
}

export function Timeline({
  session, zoom, onZoom, onSeek, onNudgeFrame, onSelectOverlay, selectedFaceBlurId, onSelectFaceBlur,
  onSelectFocusZoom, onSelectSpeed, onOverlayChange,
  onOverlayGestureStart, onOverlayGestureEnd, onOverlayGestureCancel
}: TimelineProps): React.JSX.Element {
  const duration = timelineDuration(session.segments)
  const width = Math.max(100, zoom * 100)
  const selection = deletionRange(session)
  const marks = session.marks
  const replays = replayRanges(session.segments)
  const shortPosition = shortFramePositionAtTime(session.shortFramePoints ?? [], session.playhead, session.canvas.shortFramePosition)
  const [hoverPreview, setHoverPreview] = useState<HoverPreview | null>(null)
  const timelineScrollRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const target = timelineScrollRef.current
    if (!target) return
    const onWheel = (event: WheelEvent): void => handleTimelineWheel(event, target, zoom, onZoom)
    target.addEventListener('wheel', onWheel, { passive: false })
    return () => target.removeEventListener('wheel', onWheel)
  }, [onZoom, zoom])

  const pointerToTime = (event: React.PointerEvent<HTMLDivElement>): number => {
    const rectangle = event.currentTarget.getBoundingClientRect()
    if (rectangle.width <= 0) return 0
    return Math.max(0, Math.min(duration, ((event.clientX - rectangle.left) / rectangle.width) * duration))
  }

  const updateHoverPreview = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!isHoverPointer(event)) {
      setHoverPreview(null)
      return
    }
    const outputTime = pointerToTime(event)
    const target = previewSourceAtTime(session, outputTime)
    if (!target) {
      setHoverPreview(null)
      return
    }
    const { position, source } = target
    const size = previewFrameSize(session.canvas)
    setHoverPreview({
      outputTime,
      sourceTime: position.sourceTime,
      path: source.playbackPath,
      name: source.metadata.name,
      ...size,
      ...previewPosition(event, size.popupWidth, size.popupHeight)
    })
  }

  const segmentStarts = useMemo(() => {
    const starts: number[] = []
    let cursor = 0
    for (const segment of session.segments) {
      starts.push(cursor)
      cursor += segmentOutputDuration(segment)
    }
    return starts
  }, [session.segments])

  return (
    <section className="timeline-shell" aria-label="Timeline">
      {isShortCanvas(session.canvas) && <div className="short-frame-controls">
        <button aria-label="Move frame left" title="Set frame 5% left at the playhead" disabled={shortPosition <= 0} onClick={() => onNudgeFrame?.('left')}>← Left</button>
        <button aria-label="Move frame right" title="Set frame 5% right at the playhead" disabled={shortPosition >= 1} onClick={() => onNudgeFrame?.('right')}>Right →</button>
      </div>}
      <div
        ref={timelineScrollRef}
        className="timeline-scroll"
        title="Scroll to move; Ctrl/Cmd+scroll to zoom"
      >
        <div
          className="timeline"
          style={{ width: `${width}%` }}
          onPointerDown={(event) => onSeek(pointerToTime(event))}
          onPointerMove={updateHoverPreview}
          onPointerLeave={() => setHoverPreview(null)}
        >
          <div className="video-track">
            {session.segments.map((segment, index) => (
              <TimelineVideoSegment key={segment.id} session={session} segment={segment} duration={duration} zoom={zoom}
                segmentStart={segmentStarts[index] ?? 0} onSelectSpeed={onSelectSpeed} />
            ))}
            {session.focusZooms.map((effect) => (
              <button
                type="button"
                key={effect.id}
                className="focus-zoom-range"
                style={{ left: `${percentage(effect.start, duration)}%`, width: `${percentage(effect.duration, duration)}%` }}
                title={`${effect.mode === 'circle' ? 'Circle' : 'Focus zoom'} ${effect.zoom}× ${formatTime(effect.start, session.canvas.fps)} – ${formatTime(effect.start + effect.duration, session.canvas.fps)}`}
                aria-label={`${effect.mode === 'circle' ? 'Circle' : 'Focus zoom'} ${effect.zoom}× from ${formatTime(effect.start, session.canvas.fps)} to ${formatTime(effect.start + effect.duration, session.canvas.fps)}`}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={(event) => {
                  event.stopPropagation()
                  onSelectFocusZoom?.(effect)
                }}
              >
                <span>{effect.mode === 'circle' ? `Circle ${effect.zoom}×` : `${effect.zoom}×`}</span>
              </button>
            ))}
            {(session.videoTransitions ?? []).map((effect) => <div key={effect.id} className="video-transition-range" style={{ left: `${percentage(effect.start, duration)}%`, width: `${percentage(effect.duration, duration)}%` }}><span>{effect.into && !effect.out ? 'Intro' : effect.out && !effect.into ? 'Outro' : 'Transition'}</span></div>)}
            {isShortCanvas(session.canvas) && (session.shortFramePoints ?? []).map((point) => <button
              key={point.id}
              className="short-frame-point"
              style={{ left: `${percentage(point.time, duration)}%` }}
              title={`Frame ${Math.round(point.position * 100)}% at ${formatTime(point.time, session.canvas.fps)}`}
              aria-label={`Frame position at ${formatTime(point.time, session.canvas.fps)}`}
              onPointerDown={(event) => event.stopPropagation()}
              onClick={() => onSeek(point.time)}
            >◆</button>)}
            {(session.faceBlurs ?? []).map((effect) => (
              <button
                type="button"
                key={effect.id}
                className={`face-blur-range ${selectedFaceBlurId === effect.id ? 'selected' : ''}`}
                style={{ left: `${percentage(effect.start, duration)}%`, width: `${percentage(effect.duration, duration)}%` }}
                title={`Face blur ${formatTime(effect.start, session.canvas.fps)} – ${formatTime(effect.start + effect.duration, session.canvas.fps)}`}
                aria-label={`Face blur from ${formatTime(effect.start, session.canvas.fps)} to ${formatTime(effect.start + effect.duration, session.canvas.fps)}`}
                aria-pressed={selectedFaceBlurId === effect.id}
                onPointerDown={(event) => event.stopPropagation()}
                onClick={() => onSelectFaceBlur(effect.id)}
              >
                <span>Face blur</span>
              </button>
            ))}
            {replays.map((replay) => <div key={`${replay.groupId}-${replay.start}`} className="replay-range" style={{ left: `${percentage(replay.start, duration)}%`, width: `${percentage(replay.duration, duration)}%` }}><span>Replay</span></div>)}
          </div>
          <TimelineOverlayLanes
            overlays={session.overlays}
            selectedOverlayId={session.selectedOverlayId}
            duration={duration}
            onSelectOverlay={onSelectOverlay}
            onOverlayChange={onOverlayChange}
            onOverlayGestureStart={onOverlayGestureStart}
            onOverlayGestureEnd={onOverlayGestureEnd}
            onOverlayGestureCancel={onOverlayGestureCancel}
          />
          {selection && (
            <div
              className="timeline-selection"
              style={{ left: `${percentage(selection[0], duration)}%`, width: `${percentage(selection[1] - selection[0], duration)}%` }}
            />
          )}
          {marks.map((mark, index) => (
            <div key={`${mark}-${index}`} className="timeline-mark" style={{ left: `${percentage(mark, duration)}%` }} />
          ))}
          <div className="playhead" data-edge={duration > 0 && session.playhead >= duration ? 'end' : undefined} style={{ left: `${percentage(session.playhead, duration)}%` }} />
        </div>
      </div>
      {hoverPreview && (
        <div
          className="timeline-hover-preview"
          style={{ left: hoverPreview.left, top: hoverPreview.top, width: hoverPreview.popupWidth, height: hoverPreview.popupHeight }}
          aria-label={`Preview of ${hoverPreview.name} at ${formatTime(hoverPreview.outputTime, session.canvas.fps)}`}
        >
          <TimelineHoverFrame session={session} preview={hoverPreview} />
          <span>{formatTime(hoverPreview.outputTime, session.canvas.fps)} · {hoverPreview.name}</span>
        </div>
      )}
    </section>
  )
}
