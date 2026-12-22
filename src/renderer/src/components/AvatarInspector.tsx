import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { createPortal } from 'react-dom'
import './avatar.css'
import {
  avatarDeskOptions,
  avatarGlassesOptions,
  avatarHatOptions,
  avatarLightingOptions,
  avatarNeckwearOptions,
  avatarSpeechModeOptions,
  randomizeAvatarSettings,
  type AvatarGlasses,
  type AvatarHat,
  type AvatarNeckwear,
  type AvatarOption
} from '@shared/avatar-types'
import type { AvatarAiStatus, AvatarOverlay, AvatarSettings, EditSession, Overlay } from '@shared/types'
import {
  applyAvatarPreview,
  avatarRenderKey,
  avatarTimelineKey,
  getAppliedAvatarPreview,
  subscribeAvatarPreviews,
  type AvatarRenderProgress
} from '../model/avatar-overlay'
import { useMediaUrl } from './useMediaUrl'

interface AvatarInspectorProps {
  overlay: AvatarOverlay
  session?: EditSession | null
  onPause?: () => void
  onChange: (patch: Partial<Overlay>) => void
}

function formatEta(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return 'Estimating time remaining…'
  if (seconds < 1) return 'Less than a second remaining'
  const rounded = Math.ceil(seconds)
  if (rounded < 60) return `${rounded}s remaining`
  const mins = Math.floor(rounded / 60)
  const rem = rounded % 60
  return rem === 0 ? `${mins}m remaining` : `${mins}m ${rem}s remaining`
}

interface OptionGroup<T extends string> {
  label: string
  ids: readonly T[]
}

const hatGroups: readonly OptionGroup<AvatarHat>[] = [
  { label: 'Classic', ids: ['beanie', 'cap', 'crown', 'witch', 'santa', 'antlers', 'party', 'wizard-sorting'] },
  { label: 'Angel & Demon', ids: ['angel-halo', 'demon-horns'] },
  { label: 'Stray', ids: ['stray-b12', 'stray-paperbag', 'stray-momo-hat', 'stray-sentinel'] },
  { label: 'Hogwarts', ids: ['wizard-beanie-gryffindor', 'wizard-beanie-slytherin', 'wizard-beanie-ravenclaw', 'wizard-beanie-hufflepuff', 'wizard-diadem', 'wizard-snitch'] }
]

const glassesGroups: readonly OptionGroup<AvatarGlasses>[] = [
  { label: 'Classic', ids: ['round', 'shades', 'star', 'wizard-round', 'cyber-hud'] },
  { label: 'Stray', ids: ['stray-visor', 'stray-doc-goggles'] },
  { label: 'Hogwarts', ids: ['wizard-spectrespecs', 'wizard-goggles'] }
]

const neckwearGroups: readonly OptionGroup<AvatarNeckwear>[] = [
  { label: 'Classic', ids: ['bowtie', 'tie', 'bat-bowtie', 'scarf', 'gold-bowtie'] },
  { label: 'Angel & Demon', ids: ['angel-wings', 'angel-light-wings', 'demon-wings', 'demon-collar', 'demon-wings-collar'] },
  { label: 'Stray', ids: ['stray-harness', 'stray-defluxor', 'stray-outsider-scarf'] },
  { label: 'Hogwarts', ids: ['wizard-scarf', 'wizard-tie', 'wizard-scarf-slytherin', 'wizard-tie-slytherin', 'wizard-scarf-ravenclaw', 'wizard-tie-ravenclaw', 'wizard-scarf-hufflepuff', 'wizard-tie-hufflepuff'] }
]

function GroupedOptions<T extends string>({
  options, groups
}: {
  options: readonly AvatarOption<T>[]
  groups: readonly OptionGroup<T>[]
}): React.JSX.Element {
  const labels = new Map<T, string>(options.map((opt) => [opt.value, opt.label]))
  return (
    <>
      <option value="none">{labels.get('none' as T) ?? 'None'}</option>
      {groups.map((group) => (
        <optgroup key={group.label} label={group.label}>
          {group.ids.map((id) => (
            <option key={id} value={id}>{labels.get(id) ?? id}</option>
          ))}
        </optgroup>
      ))}
    </>
  )
}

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
      <span className="avatar-range-value">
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
      <div className="export-dialog" role="dialog" aria-modal="true" aria-labelledby="avatar-apply-title">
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
        <button autoFocus disabled={cancelling} onClick={onCancel}>
          {cancelling ? 'Cancelling…' : 'Cancel'}
        </button>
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
  const [aiStatus, setAiStatus] = useState<AvatarAiStatus | null>(null)
  const [aiCheckNonce, setAiCheckNonce] = useState(0)
  const abortRef = useRef<AbortController | null>(null)
  const speechMode = overlay.avatar.speechMode ?? 'ai'

  const renderKey = session
    ? avatarRenderKey(avatarTimelineKey(session, overlay.start, overlay.duration, speechMode), overlay)
    : ''
  const applied = useSyncExternalStore(
    subscribeAvatarPreviews,
    () => (renderKey ? getAppliedAvatarPreview(overlay.id, renderKey) : null),
    () => null
  )

  useEffect(() => () => { abortRef.current?.abort() }, [])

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
            className={`wide-button ${applied ? '' : 'primary'}`}
            disabled={Boolean(applyProgress)}
            onClick={() => void applyAvatar()}
          >
            {applied ? 'Re-apply Avatar' : 'Apply Avatar'}
          </button>
          {aiNotice}
          {applyError && <p className="avatar-apply-error">{applyError}</p>}
        </div>
      )}

      <button type="button" className="wide-button" onClick={randomizeAvatar}>Randomize avatar</button>

      <label className="control-row">
        <span>Hat</span>
        <select aria-label="Hat" value={overlay.avatar.hat} onChange={(e) => updateAvatar({ hat: e.target.value as AvatarSettings['hat'] })}>
          <GroupedOptions options={avatarHatOptions} groups={hatGroups} />
        </select>
      </label>

      <label className="control-row">
        <span>Glasses</span>
        <select aria-label="Glasses" value={overlay.avatar.glasses} onChange={(e) => updateAvatar({ glasses: e.target.value as AvatarSettings['glasses'] })}>
          <GroupedOptions options={avatarGlassesOptions} groups={glassesGroups} />
        </select>
      </label>

      <label className="control-row">
        <span>Neckwear</span>
        <select aria-label="Neckwear" value={overlay.avatar.neckwear} onChange={(e) => updateAvatar({ neckwear: e.target.value as AvatarSettings['neckwear'] })}>
          <GroupedOptions options={avatarNeckwearOptions} groups={neckwearGroups} />
        </select>
      </label>

      <label className="control-row">
        <span>Desk</span>
        <select aria-label="Desk" value={overlay.avatar.desk} onChange={(e) => updateAvatar({ desk: e.target.value as AvatarSettings['desk'] })}>
          {avatarDeskOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>
      </label>

      <label className="control-row">
        <span>Lighting</span>
        <select aria-label="Lighting" value={overlay.avatar.lighting} onChange={(e) => updateAvatar({ lighting: e.target.value as AvatarSettings['lighting'] })}>
          {avatarLightingOptions.map((opt) => <option key={opt.value} value={opt.value}>{opt.label}</option>)}
        </select>
      </label>

      <AvatarRange label="Expressions" value={overlay.avatar.expressionStrength} min={0} max={1.5} step={0.05} onChange={(expressionStrength) => updateAvatar({ expressionStrength })} />
      <AvatarRange label="Head motion" value={overlay.avatar.headMotion} min={0} max={1.5} step={0.05} onChange={(headMotion) => updateAvatar({ headMotion })} />
      <AvatarRange label="Paw activity" value={overlay.avatar.pawReactivity} min={0} max={1.5} step={0.05} onChange={(pawReactivity) => updateAvatar({ pawReactivity })} />
      <AvatarRange label="Fur fluffiness" value={overlay.avatar.fluffiness} min={0.5} max={1.5} step={0.05} onChange={(fluffiness) => updateAvatar({ fluffiness })} />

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
