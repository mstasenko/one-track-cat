import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  avatarThumbnailPresetOptions,
  type AvatarSettings,
  type AvatarThumbnailPreset
} from '@shared/avatar-types'
import { sculpt } from '../avatar/character'
import { Mesh } from '../avatar/mesh'
import { thumbnailPose } from '../avatar/thumbnail'
import { createAvatarRenderer, type AvatarRenderer } from '../avatar/webgl'

const PREVIEW_CANVAS_SIZE = 256
const PREVIEW_DETAIL = 0.55
const PREVIEW_WINDOW_WIDTH = 188
const PREVIEW_WINDOW_HEIGHT = 210
const PREVIEW_GAP = 12
const PREVIEW_MARGIN = 12

interface AnchorPos {
  left: number
  top: number
}

interface AvatarThumbnailPreviewWindowProps {
  anchor: AnchorPos
  photoPath: string
  settings: AvatarSettings
  preset: AvatarThumbnailPreset
  label: string
}

function AvatarThumbnailPreviewWindow({
  anchor, photoPath, settings, preset, label
}: AvatarThumbnailPreviewWindowProps): React.JSX.Element {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const rendererRef = useRef<AvatarRenderer | null>(null)
  const meshRef = useRef<Mesh | null>(null)
  const [ready, setReady] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    const isAborted = (): boolean => controller.signal.aborted
    const api = window.otc.avatar
    const canvas = canvasRef.current
    if (!api?.defaults || !canvas) return
    void (async () => {
      try {
        const defaults = await api.defaults()
        if (isAborted()) return
        const [resolvedPhoto, coatUrl] = await Promise.all([
          window.otc.getPathUrl(photoPath),
          window.otc.getPathUrl(defaults.coatPath)
        ])
        if (isAborted()) return
        const renderer = await createAvatarRenderer(canvas, {
          photoUrl: resolvedPhoto,
          coatUrl,
          loseContextOnDispose: true
        })
        if (isAborted()) {
          renderer.dispose()
          return
        }
        rendererRef.current = renderer
        if (renderer.cat && !renderer.isContextLost()) setReady(true)
      } catch {
        // Leave preview blank when WebGL2 or defaults lookup is unavailable.
      }
    })()
    return () => {
      controller.abort()
      rendererRef.current?.dispose()
      rendererRef.current = null
    }
  }, [photoPath])

  useEffect(() => {
    const renderer = rendererRef.current
    if (!ready || !renderer?.cat || renderer.isContextLost()) return
    const mesh = (meshRef.current ??= new Mesh())
    mesh.detail = PREVIEW_DETAIL
    const pose = thumbnailPose(settings, preset)
    sculpt(mesh, renderer.cat, pose)
    if (mesh.n * 16 <= mesh.vertices.length && mesh.count <= mesh.indices.length) {
      renderer.drawPrepared(mesh, pose)
    }
  }, [ready, settings, preset])

  return createPortal(
    <div
      className="avatar-thumbnail-preview-window"
      role="status"
      aria-live="off"
      style={{ left: `${String(anchor.left)}px`, top: `${String(anchor.top)}px` }}
    >
      <div className="avatar-thumbnail-preview-stage">
        <canvas
          ref={canvasRef}
          width={PREVIEW_CANVAS_SIZE}
          height={PREVIEW_CANVAS_SIZE}
          aria-label="Thumbnail PNG preview"
          className="avatar-thumbnail-preview-canvas"
        />
      </div>
      <span className="avatar-thumbnail-preview-caption">{label}</span>
    </div>,
    document.body
  )
}

interface AvatarThumbnailPickerProps {
  photoPath: string
  settings: AvatarSettings
  value: AvatarThumbnailPreset
  saving: boolean
  saveDisabled: boolean
  onChange: (preset: AvatarThumbnailPreset) => void
  onSave: () => void
}

function revealOption(element: Element | null | undefined): void {
  if (element && typeof element.scrollIntoView === 'function') element.scrollIntoView({ block: 'nearest' })
}

function previewAnchor(field: HTMLElement | null): AnchorPos {
  if (!field) return { left: 262, top: 120 }
  const rect = field.getBoundingClientRect()
  const maxLeft = Math.max(PREVIEW_MARGIN, window.innerWidth - PREVIEW_WINDOW_WIDTH - PREVIEW_MARGIN)
  const maxTop = Math.max(PREVIEW_MARGIN, window.innerHeight - PREVIEW_WINDOW_HEIGHT - PREVIEW_MARGIN)
  return {
    left: Math.min(maxLeft, Math.max(PREVIEW_MARGIN, Math.round(rect.right + PREVIEW_GAP))),
    top: Math.min(maxTop, Math.max(PREVIEW_MARGIN, Math.round(rect.top)))
  }
}

export function AvatarThumbnailPicker({
  photoPath, settings, value, saving, saveDisabled, onChange, onSave
}: AvatarThumbnailPickerProps): React.JSX.Element {
  const id = useId()
  const listId = `${id}-list`
  const fieldRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const pointerRef = useRef<{ x: number; y: number } | null>(null)
  const [open, setOpen] = useState(false)
  const [active, setActive] = useState<AvatarThumbnailPreset | null>(null)
  const [anchor, setAnchor] = useState<AnchorPos>({ left: 262, top: 120 })

  const shown = active ?? value
  const labelOf = (preset: AvatarThumbnailPreset): string =>
    avatarThumbnailPresetOptions.find((opt) => opt.value === preset)?.label ?? preset
  const optionId = (preset: AvatarThumbnailPreset): string => `${id}-opt-${preset}`

  useLayoutEffect(() => {
    if (!open) return
    const updateAnchor = (): void => setAnchor(previewAnchor(fieldRef.current))
    updateAnchor()
    window.addEventListener('resize', updateAnchor)
    window.addEventListener('scroll', updateAnchor, true)
    return () => {
      window.removeEventListener('resize', updateAnchor)
      window.removeEventListener('scroll', updateAnchor, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    listRef.current?.focus()
    revealOption(listRef.current?.querySelector('[aria-selected="true"]'))
  }, [open])

  const openList = (): void => {
    setAnchor(previewAnchor(fieldRef.current))
    setActive(null)
    setOpen(true)
  }

  const close = (restoreFocus: boolean): void => {
    setOpen(false)
    setActive(null)
    pointerRef.current = null
    if (restoreFocus) triggerRef.current?.focus()
  }

  const choose = (preset: AvatarThumbnailPreset): void => {
    close(true)
    if (preset !== value) onChange(preset)
  }

  const step = (delta: number): void => {
    pointerRef.current = null
    const idx = avatarThumbnailPresetOptions.findIndex((opt) => opt.value === shown)
    const next = avatarThumbnailPresetOptions[Math.max(0, Math.min(avatarThumbnailPresetOptions.length - 1, idx + delta))]
    if (!next) return
    setActive(next.value)
    revealOption(document.getElementById(optionId(next.value)))
  }

  const optionAt = (target: EventTarget): AvatarThumbnailPreset | null => {
    if (!(target instanceof Element) || !listRef.current?.contains(target)) return null
    const val = target.closest<HTMLElement>('[role="option"]')?.dataset.value
    return val && avatarThumbnailPresetOptions.some((opt) => opt.value === val) ? val as AvatarThumbnailPreset : null
  }

  const onListKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key === 'ArrowDown') step(1)
    else if (event.key === 'ArrowUp') step(-1)
    else if (event.key === 'Enter' || event.key === ' ') choose(shown)
    else if (event.key === 'Escape') close(true)
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  const onTriggerKeyDown = (event: React.KeyboardEvent): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    event.preventDefault()
    event.stopPropagation()
    if (!open) openList()
    else {
      listRef.current?.focus()
      step(event.key === 'ArrowDown' ? 1 : -1)
    }
  }

  const onFieldKeyDown = (event: React.KeyboardEvent): void => {
    if (!open || event.key !== 'Escape') return
    event.preventDefault()
    event.stopPropagation()
    close(true)
  }

  const onBlur = (event: React.FocusEvent<HTMLDivElement>): void => {
    if (open && !event.currentTarget.contains(event.relatedTarget)) close(false)
  }

  const onHoverTarget = (target: EventTarget | null): void => {
    const preset = target ? optionAt(target) : null
    if (preset !== null && preset !== active) setActive(preset)
  }

  const onListPointer = (event: React.MouseEvent): void => {
    pointerRef.current = { x: event.clientX, y: event.clientY }
    onHoverTarget(event.target)
  }

  const onListScroll = (): void => {
    const pt = pointerRef.current
    if (!pt || typeof document.elementFromPoint !== 'function') return
    onHoverTarget(document.elementFromPoint(pt.x, pt.y))
  }

  return (
    <div ref={fieldRef} className="avatar-thumbnail-field" onBlur={onBlur} onKeyDown={onFieldKeyDown}>
      <div className="avatar-thumbnail-row">
        <button
          ref={triggerRef}
          type="button"
          role="combobox"
          aria-label="Thumbnail pose"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          className="avatar-item-trigger avatar-thumbnail-trigger"
          disabled={saving}
          onClick={() => { if (open) close(true); else openList() }}
          onKeyDown={onTriggerKeyDown}
        >
          <span className="avatar-item-trigger-label">{labelOf(value)}</span>
          <span aria-hidden="true" className="avatar-item-chevron">{open ? '▴' : '▾'}</span>
        </button>
        <button type="button" disabled={saveDisabled} onClick={() => { if (open) close(false); onSave() }}>
          {saving ? 'Saving…' : 'Save PNG'}
        </button>
      </div>
      {open && (
        <div className="avatar-item-popover avatar-thumbnail-popover" onMouseDown={(event) => event.preventDefault()}>
          <div
            ref={listRef}
            id={listId}
            tabIndex={-1}
            role="listbox"
            aria-label="Thumbnail pose"
            aria-activedescendant={optionId(shown)}
            className="avatar-item-list"
            onKeyDown={onListKeyDown}
            onMouseOver={onListPointer}
            onMouseMove={onListPointer}
            onWheel={onListPointer}
            onScroll={onListScroll}
            onMouseLeave={() => { pointerRef.current = null; setActive(null) }}
            onClick={(event) => { const preset = optionAt(event.target); if (preset !== null) choose(preset) }}
          >
            {avatarThumbnailPresetOptions.map((opt) => (
              <div
                key={opt.value}
                id={optionId(opt.value)}
                role="option"
                aria-selected={opt.value === value}
                data-value={opt.value}
                className={`avatar-item-option${opt.value === shown ? ' is-active' : ''}`}
              >
                {opt.label}
              </div>
            ))}
          </div>
        </div>
      )}
      {open && (
        <AvatarThumbnailPreviewWindow
          key={photoPath}
          anchor={anchor}
          photoPath={photoPath}
          settings={settings}
          preset={shown}
          label={labelOf(shown)}
        />
      )}
    </div>
  )
}
