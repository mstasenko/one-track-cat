import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import './avatar.css'
import { avatarSlotGroups } from '@shared/avatar-items'
import {
  avatarDeskOptions,
  avatarGlassesOptions,
  avatarHatOptions,
  avatarLightingOptions,
  avatarNeckwearOptions,
  avatarPetOptions,
  avatarPresenceOptions,
  avatarSpeechModeOptions,
  avatarThumbnailPresetOptions,
  randomizeAvatarSettings,
  type AvatarPresence,
  type AvatarThumbnailPreset
} from '@shared/avatar-types'
import type { AvatarAiStatus, AvatarOverlay, AvatarSettings, EditSession, Overlay } from '@shared/types'
import { renderAvatarThumbnailPng } from '../avatar/thumbnail'
import {
  applyAvatarPreview,
  avatarFullPreviewKey,
  getAppliedAvatarPreview,
  hydrateCachedAvatarPreview,
  noteLatestOverlayKey,
  subscribeAvatarPreviews,
  type AvatarRenderProgress
} from '../model/avatar-overlay'
import { previewAvatarItem } from '../model/avatar-item-preview'
import { useMediaUrl } from './useMediaUrl'
import { AvatarItemPicker } from './AvatarItemPicker'
import { formatEta } from './dialog-helpers'

interface AvatarInspectorProps {
  overlay: AvatarOverlay
  session?: EditSession | null
  onPause?: () => void
  onChange: (patch: Partial<Overlay>) => void
}

const hatGroups = avatarSlotGroups('hat')
const glassesGroups = avatarSlotGroups('glasses')
const neckwearGroups = avatarSlotGroups('neckwear')
const petGroups = avatarSlotGroups('pet')

function AvatarRange({
  label, value, min, max, step, onChange
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  onChange: (value: number) => void
}): React.JSX.Element {
  return (
    <label className="control-row avatar-range-row">
      <span>{label}</span>
      <span className="range-value">
        <input
          type="range"
          aria-label={label}
          min={min}
          max={max}
          step={step}
          value={value}
          onChange={(event) => onChange(Number(event.target.value))}
        />
        <output>{Math.round(value * 100)}%</output>
      </span>
    </label>
  )
}

function AvatarApplyDialog({
  progress,
  cancelling,
  onCancel
}: {
  progress: AvatarRenderProgress | null
  cancelling: boolean
  onCancel: () => void
}): React.JSX.Element | null {
  if (!progress) return null
  const phaseLabel = cancelling
    ? 'Stopping'
    : progress.phase === 'downloading'
      ? 'Downloading AI models'
      : progress.phase === 'analyzing'
        ? 'Analyzing audio & motion'
        : progress.phase === 'finalizing'
          ? 'Finalizing video'
          : 'Rendering 3D avatar'
  const determinate = progress.phase === 'rendering' || progress.phase === 'downloading'
  return createPortal(
    <div className="modal-backdrop export-backdrop">
      <div className="hud-dialog export-dialog" role="dialog" aria-modal="true" aria-labelledby="avatar-apply-title">
        <h2 id="avatar-apply-title">Applying 3D Cat Avatar</h2>
        <div className="export-progress-track">
          {determinate
            ? <progress aria-label="Avatar apply progress" max="1" value={progress.fraction} />
            : <progress aria-label="Preparing avatar" />}
          <span className="export-scanner" aria-hidden="true">
            <span className="export-scanner-sweep" />
          </span>
        </div>
        <p>{cancelling ? 'Cancelling… cleaning up temporary frames.' : progress.message}</p>
        <div className="export-status" aria-live="polite">
          <span>Phase: {phaseLabel}</span>
          <span>{cancelling ? 'Stopping render…' : `ETA: ${formatEta(progress.etaSeconds)}`}</span>
        </div>
        <div className="dialog-actions">
          <button autoFocus disabled={cancelling} onClick={onCancel}>
            {cancelling ? 'Cancelling…' : 'Cancel'}
          </button>
        </div>
      </div>
    </div>,
    document.body
  )
}

export function AvatarInspector({ overlay, session, onPause, onChange }: AvatarInspectorProps): React.JSX.Element {
  const photoUrl = useMediaUrl(overlay.path)
  const [applyProgress, setApplyProgress] = useState<AvatarRenderProgress | null>(null)
  const [applyError, setApplyError] = useState<string | null>(null)
  const [cancellingApply, setCancellingApply] = useState(false)
  const [thumbnailPreset, setThumbnailPreset] = useState<AvatarThumbnailPreset>('shocked')
  const [savingThumbnail, setSavingThumbnail] = useState(false)
  const [thumbnailError, setThumbnailError] = useState<string | null>(null)
  const [aiStatus, setAiStatus] = useState<AvatarAiStatus | null>(null)
  const [aiCheckNonce, setAiCheckNonce] = useState(0)
  const abortRef = useRef<AbortController | null>(null)
  const thumbAbortRef = useRef<AbortController | null>(null)
  const speechMode = overlay.avatar.speechMode ?? 'ai'
  const presence: AvatarPresence = overlay.avatar.presence ?? 'steady'

  const renderKey = session ? avatarFullPreviewKey(session, overlay) : ''
  const applied = useSyncExternalStore(
    subscribeAvatarPreviews,
    () => (renderKey ? getAppliedAvatarPreview(overlay.id, renderKey) : null),
    () => null
  )

  useEffect(() => {
    if (!session) return
    noteLatestOverlayKey(overlay.id, renderKey)
    if (!applied) void hydrateCachedAvatarPreview(overlay, session)
  }, [applied, overlay, session, renderKey])

  useEffect(() => () => { abortRef.current?.abort() }, [])
  useEffect(() => () => { thumbAbortRef.current?.abort() }, [overlay.id])

  useEffect(() => {
    if (speechMode !== 'ai') return
    const lookup = window.otc.avatar?.aiStatus
    if (!lookup) return
    let cancelled = false
    lookup()
      .then((status) => { if (!cancelled) setAiStatus(status) })
      .catch(() => { if (!cancelled) setAiStatus(null) })
    return () => { cancelled = true }
  }, [speechMode, aiCheckNonce])

  const aiNotice = speechMode === 'ai' && aiStatus !== null && !aiStatus.runtimeAvailable ? (
    <p className="avatar-ai-notice" role="status">
      Optional voice-pack is not installed — falling back to Standard CPU speech sync until voice-pack is placed beside OneTrackCat.
    </p>
  ) : null

  const updateAvatar = (patch: Partial<AvatarSettings>): void => {
    onChange({ avatar: { ...overlay.avatar, ...patch } })
  }
  const previewItem = (patch: Partial<AvatarSettings> | null): void => { previewAvatarItem(overlay.id, patch) }

  const applyAvatar = async (): Promise<void> => {
    if (!session || applyProgress) return
    onPause?.()
    setApplyError(null)
    setCancellingApply(false)
    const controller = new AbortController()
    abortRef.current = controller
    setApplyProgress({
      phase: 'analyzing',
      fraction: 0,
      message: speechMode === 'ai' ? 'Preparing AI speech models and analysis…' : 'Analyzing speech and gameplay motion…'
    })
    try {
      await applyAvatarPreview(overlay, session, {
        signal: controller.signal,
        onProgress: (p) => { if (!controller.signal.aborted) setApplyProgress(p) }
      })
    } catch (error) {
      if (!controller.signal.aborted) {
        setApplyError(error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (abortRef.current === controller) abortRef.current = null
      setApplyProgress(null)
      setCancellingApply(false)
      setAiCheckNonce((count) => count + 1)
    }
  }

  const cancelApply = (): void => {
    setCancellingApply(true)
    abortRef.current?.abort()
  }

  const pickPhoto = async (): Promise<void> => {
    try {
      const selected = await window.otc.avatar?.pickPhoto()
      if (selected) onChange({ path: selected })
    } catch {
      // Ignore canceled or inaccessible portrait picks; keep the active portrait.
    }
  }

  const resetTilly = async (): Promise<void> => {
    try {
      const defaults = await window.otc.avatar?.defaults()
      if (defaults?.photoPath) onChange({ path: defaults.photoPath })
    } catch {
      // Keep the active portrait if defaults lookup fails.
    }
  }

  const randomizeAvatar = (): void => {
    onChange({ avatar: randomizeAvatarSettings(overlay.avatar) })
  }

  const saveThumbnail = async (): Promise<void> => {
    const api = window.otc.avatar
    if (!api?.saveThumbnail || savingThumbnail || applyProgress) return
    const controller = new AbortController()
    const isAborted = (): boolean => controller.signal.aborted
    thumbAbortRef.current?.abort()
    thumbAbortRef.current = controller
    setThumbnailError(null)
    setSavingThumbnail(true)
    try {
      const defaults = await api.defaults()
      if (isAborted()) return
      const [resolvedPhoto, coatUrl] = await Promise.all([
        window.otc.getPathUrl(overlay.path),
        window.otc.getPathUrl(defaults.coatPath)
      ])
      if (isAborted()) return
      const png = await renderAvatarThumbnailPng({
        photoUrl: resolvedPhoto,
        coatUrl,
        settings: overlay.avatar,
        preset: thumbnailPreset,
        signal: controller.signal
      })
      if (isAborted()) return
      await api.saveThumbnail(png, thumbnailPreset)
    } catch (error) {
      if (!isAborted()) {
        setThumbnailError(error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (thumbAbortRef.current === controller) {
        thumbAbortRef.current = null
        setSavingThumbnail(false)
      }
    }
  }

  return (
    <div className="avatar-inspector" data-avatar-applying={applyProgress ? 'true' : undefined}>
      <div className="avatar-photo-card">
        {photoUrl && <img className="avatar-photo-thumb" src={photoUrl} alt="Avatar portrait" />}
        <div className="avatar-photo-actions">
          <button type="button" onClick={() => void pickPhoto()}>Choose cat photo…</button>
          <button type="button" onClick={() => void resetTilly()}>Reset to Tilly</button>
        </div>
      </div>

      {session && (
        <div className="avatar-apply-card">
          <button
            type="button"
            className={`wide-button${applied ? '' : ' btn-action'}`}
            disabled={Boolean(applyProgress)}
            onClick={() => void applyAvatar()}
          >
            {applied ? 'Re-apply Avatar' : 'Apply Avatar'}
          </button>
          {aiNotice}
          {applyError && <p className="avatar-apply-error" role="alert">{applyError}</p>}
        </div>
      )}

      <button type="button" className="wide-button" onClick={randomizeAvatar}>Randomize avatar</button>

      <div className="avatar-thumbnail-row">
        <select
          aria-label="Thumbnail pose"
          value={thumbnailPreset}
          disabled={savingThumbnail}
          onChange={(e) => setThumbnailPreset(e.target.value as AvatarThumbnailPreset)}
        >
          {avatarThumbnailPresetOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>
        <button
          type="button"
          disabled={savingThumbnail || Boolean(applyProgress) || !window.otc.avatar?.saveThumbnail}
          onClick={() => void saveThumbnail()}
        >
          {savingThumbnail ? 'Saving…' : 'Save Thumbnail PNG…'}
        </button>
      </div>
      {thumbnailError && <p className="avatar-apply-error" role="alert">{thumbnailError}</p>}

      <AvatarItemPicker label="Hat" value={overlay.avatar.hat} options={avatarHatOptions} groups={hatGroups}
        onChoose={(hat) => updateAvatar({ hat })} onPreview={(hat) => previewItem(hat === null ? null : { hat })} />
      <AvatarItemPicker label="Glasses" value={overlay.avatar.glasses} options={avatarGlassesOptions} groups={glassesGroups}
        onChoose={(glasses) => updateAvatar({ glasses })} onPreview={(glasses) => previewItem(glasses === null ? null : { glasses })} />
      <AvatarItemPicker label="Neckwear" value={overlay.avatar.neckwear} options={avatarNeckwearOptions} groups={neckwearGroups}
        onChoose={(neckwear) => updateAvatar({ neckwear })} onPreview={(neckwear) => previewItem(neckwear === null ? null : { neckwear })} />
      <AvatarItemPicker label="Pet" value={overlay.avatar.pet} options={avatarPetOptions} groups={petGroups}
        onChoose={(pet) => updateAvatar({ pet })} onPreview={(pet) => previewItem(pet === null ? null : { pet })} />
      <AvatarItemPicker label="Desk" value={overlay.avatar.desk} options={avatarDeskOptions}
        onChoose={(desk) => updateAvatar({ desk })} onPreview={(desk) => previewItem(desk === null ? null : { desk })} />
      <AvatarItemPicker label="Lighting" value={overlay.avatar.lighting} options={avatarLightingOptions}
        onChoose={(lighting) => updateAvatar({ lighting })} onPreview={(lighting) => previewItem(lighting === null ? null : { lighting })} />

      <AvatarRange label="Expressions" value={overlay.avatar.expressionStrength} min={0} max={1.5} step={0.05} onChange={(expressionStrength) => updateAvatar({ expressionStrength })} />
      <AvatarRange label="Head motion" value={overlay.avatar.headMotion} min={0} max={1.5} step={0.05} onChange={(headMotion) => updateAvatar({ headMotion })} />
      <AvatarRange label="Paw activity" value={overlay.avatar.pawReactivity} min={0} max={1.5} step={0.05} onChange={(pawReactivity) => updateAvatar({ pawReactivity })} />
      <AvatarRange label="Fur fluffiness" value={overlay.avatar.fluffiness} min={0.5} max={1.5} step={0.05} onChange={(fluffiness) => updateAvatar({ fluffiness })} />

      <label className="control-row">
        <span>Stage presence</span>
        <select aria-label="Stage presence" value={presence} onChange={(e) => updateAvatar({ presence: e.target.value as AvatarPresence })}>
          {avatarPresenceOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>
      </label>

      <label className="control-row">
        <span>Speech sync</span>
        <select aria-label="Speech sync" value={speechMode} onChange={(e) => updateAvatar({ speechMode: e.target.value as AvatarSettings['speechMode'] })}>
          {avatarSpeechModeOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>
      </label>
      {!session && aiNotice}

      <AvatarApplyDialog progress={applyProgress} cancelling={cancellingApply} onCancel={cancelApply} />
    </div>
  )
}
