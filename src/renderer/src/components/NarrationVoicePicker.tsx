import { useEffect, useId, useMemo, useRef, useState } from 'react'
import {
  narrationCustomVoiceMaxLength,
  narrationDefaultCustomVoiceSeed,
  type NarrationVoicePreset,
  type NarrationVoicePreviewResult,
  type NarrationVoiceSelection
} from '@shared/narration-api'
import { NarrationVoiceList, type VoiceOptionItem } from './NarrationVoiceList'

interface NarrationVoicePickerProps {
  presets: readonly NarrationVoicePreset[]
  voiceId: string
  customVoicePrompt: string
  customVoiceSeed: number | undefined
  disabled: boolean
  canPreview: boolean
  previewVoice: ((options: NarrationVoiceSelection) => Promise<NarrationVoicePreviewResult>) | undefined
  onChange: (changes: NarrationVoiceSelection) => void
  onError: (message: unknown) => void
}

function groupByCategory(presets: readonly NarrationVoicePreset[]): [string, NarrationVoicePreset[]][] {
  const groups = new Map<string, NarrationVoicePreset[]>()
  for (const preset of presets) {
    const bucket = groups.get(preset.category) ?? []
    bucket.push(preset)
    groups.set(preset.category, bucket)
  }
  return [...groups.entries()]
}

function isAbortLike(reason: unknown): boolean {
  return /\b(?:cancelled|canceled|aborted|aborterror)\b/iu.test(String(reason))
}

function presetSelection(preset: NarrationVoicePreset): NarrationVoiceSelection {
  return { voiceId: preset.id, customVoicePrompt: preset.prompt ?? '', customVoiceSeed: preset.seed }
}

const HOVER_PREVIEW_MS = 150
const CUSTOM_TARGET = '__custom__'

export function NarrationVoicePicker({
  presets,
  voiceId,
  customVoicePrompt,
  customVoiceSeed,
  disabled,
  canPreview,
  previewVoice,
  onChange,
  onError
}: NarrationVoicePickerProps): React.JSX.Element {
  const listboxId = useId()
  const customId = useId()
  const [open, setOpen] = useState(false)
  const [highlightedId, setHighlightedId] = useState(voiceId)
  const [previewState, setPreviewState] = useState<'idle' | 'loading' | 'playing'>('idle')
  const [playingVoiceId, setPlayingVoiceId] = useState<string | null>(null)
  const pickerRef = useRef<HTMLDivElement | null>(null)
  const triggerRef = useRef<HTMLButtonElement | null>(null)
  const audioRef = useRef<HTMLAudioElement | null>(null)
  const urlRef = useRef<string | null>(null)
  const requestRef = useRef(0)
  const hoverTimerRef = useRef<number | null>(null)

  const categoryGroups = useMemo(() => groupByCategory(presets), [presets])
  const flatOptions = useMemo<VoiceOptionItem[]>(() => [
    { id: 'original' },
    ...categoryGroups.flatMap(([, items]) => items.map((preset) => ({ id: preset.id, preset })))
  ], [categoryGroups])
  const selectedPreset = useMemo(() => presets.find((item) => item.id === voiceId), [presets, voiceId])
  const hasCustom = customVoicePrompt.trim().length > 0
  const customOverridesPreset = hasCustom && customVoicePrompt.trim() !== (selectedPreset?.prompt ?? '')

  const clearHoverTimer = (): void => {
    if (hoverTimerRef.current !== null) {
      window.clearTimeout(hoverTimerRef.current)
      hoverTimerRef.current = null
    }
  }

  const stopPreview = (): void => {
    requestRef.current += 1
    if (audioRef.current) {
      audioRef.current.pause()
      audioRef.current.src = ''
      audioRef.current = null
    }
    if (urlRef.current) {
      URL.revokeObjectURL(urlRef.current)
      urlRef.current = null
    }
    setPreviewState('idle')
    setPlayingVoiceId(null)
  }

  const closePopover = (restoreFocus = false): void => {
    clearHoverTimer()
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }

  useEffect(() => () => {
    clearHoverTimer()
    stopPreview()
  }, [])

  useEffect(() => {
    if (!open) return
    const handleOutside = (event: MouseEvent): void => {
      if (pickerRef.current && !pickerRef.current.contains(event.target as Node)) {
        if (hoverTimerRef.current !== null) {
          window.clearTimeout(hoverTimerRef.current)
          hoverTimerRef.current = null
        }
        setOpen(false)
      }
    }
    document.addEventListener('mousedown', handleOutside)
    return () => { document.removeEventListener('mousedown', handleOutside) }
  }, [open])

  const runPreview = async (
    targetId: string,
    selection: NarrationVoiceSelection,
    toggleIfActive = false
  ): Promise<void> => {
    if (!previewVoice) return
    if (toggleIfActive && playingVoiceId === targetId && previewState !== 'idle') {
      stopPreview()
      return
    }
    stopPreview()
    const token = requestRef.current
    setPlayingVoiceId(targetId)
    setPreviewState('loading')
    try {
      const result = await previewVoice(selection)
      if (token !== requestRef.current) return
      const url = URL.createObjectURL(new Blob([new Uint8Array(result.bytes)], { type: result.mimeType }))
      urlRef.current = url
      const audio = new Audio(url)
      audioRef.current = audio
      audio.addEventListener('ended', () => { if (token === requestRef.current) stopPreview() }, { once: true })
      audio.addEventListener('error', () => { if (token === requestRef.current) stopPreview() }, { once: true })
      setPreviewState('playing')
      await audio.play()
    } catch (reason) {
      if (token === requestRef.current) {
        stopPreview()
        if (!isAbortLike(reason)) onError(reason)
      }
    }
  }

  const currentSelection = (target: 'preset' | 'custom', overrideSeed?: number): NarrationVoiceSelection => {
    const effectiveSeed = overrideSeed ?? customVoiceSeed
    return {
      ...(voiceId !== 'original' ? { voiceId } : {}),
      ...(hasCustom ? { customVoicePrompt: customVoicePrompt.trim() } : {}),
      ...(effectiveSeed !== undefined
        ? { customVoiceSeed: effectiveSeed }
        : target === 'custom' ? { customVoiceSeed: narrationDefaultCustomVoiceSeed } : {})
    }
  }

  const handleSelect = (nextId: string): void => {
    closePopover()
    if (nextId === 'original') {
      stopPreview()
      onChange({ voiceId: 'original', customVoicePrompt: '', customVoiceSeed: undefined })
      return
    }
    const picked = presets.find((item) => item.id === nextId)
    if (picked) {
      const nextSelection = presetSelection(picked)
      onChange(nextSelection)
      if (picked.pregenerated && canPreview && previewVoice) {
        if (playingVoiceId !== picked.id || previewState === 'idle') {
          void runPreview(picked.id, nextSelection)
        }
      } else {
        stopPreview()
      }
      return
    }
    stopPreview()
    onChange({ voiceId: nextId, customVoicePrompt: '', customVoiceSeed: undefined })
  }

  const moveHighlight = (delta: number): void => {
    if (!flatOptions.length) return
    const currentIndex = flatOptions.findIndex((item) => item.id === (open ? highlightedId : voiceId))
    const baseIndex = currentIndex >= 0 ? currentIndex : 0
    const nextIndex = open ? Math.max(0, Math.min(flatOptions.length - 1, baseIndex + delta)) : baseIndex
    const nextItem = flatOptions[nextIndex]
    if (!nextItem) return
    setOpen(true)
    setHighlightedId(nextItem.id)
    clearHoverTimer()
    if (nextItem.preset?.pregenerated && canPreview && previewVoice) {
      void runPreview(nextItem.preset.id, presetSelection(nextItem.preset))
    }
    const row = pickerRef.current?.querySelector<HTMLElement>(`[data-voice-id="${nextItem.id}"]`)
    if (row && typeof row.scrollIntoView === 'function') row.scrollIntoView({ block: 'nearest' })
  }

  const handleKeyDown = (event: React.KeyboardEvent): void => {
    if (disabled) return
    if (event.key === 'ArrowDown') { event.preventDefault(); moveHighlight(1); return }
    if (event.key === 'ArrowUp') { event.preventDefault(); moveHighlight(-1); return }
    if (event.key === 'Escape' && open) { event.preventDefault(); closePopover(true); return }
    if (event.key === 'Enter' && open) { event.preventDefault(); handleSelect(highlightedId) }
  }

  const handleHoverOption = (item: VoiceOptionItem): void => {
    setHighlightedId(item.id)
    clearHoverTimer()
    if (!item.preset?.pregenerated || !canPreview || !previewVoice) return
    const preset = item.preset
    hoverTimerRef.current = window.setTimeout(() => {
      hoverTimerRef.current = null
      void runPreview(preset.id, presetSelection(preset))
    }, HOVER_PREVIEW_MS)
  }

  const reroll = (): void => {
    const baseSeed = customVoiceSeed ?? (hasCustom ? narrationDefaultCustomVoiceSeed : selectedPreset?.seed ?? narrationDefaultCustomVoiceSeed)
    const nextSeed = (baseSeed + 1) >>> 0
    onChange({ customVoiceSeed: nextSeed })
    if (canPreview && previewVoice && (hasCustom || voiceId !== 'original')) {
      const targetId = hasCustom ? CUSTOM_TARGET : voiceId
      void runPreview(targetId, currentSelection(hasCustom ? 'custom' : 'preset', nextSeed))
    }
  }

  const committedTargetId = hasCustom && customOverridesPreset ? CUSTOM_TARGET : voiceId
  const glyphFor = (targetId: string): string =>
    playingVoiceId === targetId ? (previewState === 'playing' ? '■' : previewState === 'loading' ? '…' : '▶') : '▶'
  const triggerLabel = selectedPreset ? `${selectedPreset.name} — ${selectedPreset.tagline}` : 'Original speaker'

  return <>
    <div ref={pickerRef} className="narration-voice-field" onKeyDown={handleKeyDown}>
      <div className="control-row narration-voice-row">
        <span>Voice</span>
        <div className="narration-voice-combo">
          <div className="narration-voice-controls">
            <button
              ref={triggerRef}
              type="button"
              role="combobox"
              aria-label="Voice"
              aria-expanded={open}
              aria-haspopup="listbox"
              aria-controls={open ? listboxId : undefined}
              disabled={disabled}
              className="narration-voice-trigger"
              style={{ opacity: customOverridesPreset ? 0.55 : 1 }}
              onClick={() => {
                if (open) closePopover()
                else { setHighlightedId(voiceId); setOpen(true) }
              }}
            >
              <span className="narration-voice-trigger-label">{triggerLabel}</span>
              <span aria-hidden="true" className="narration-voice-chevron">{open ? '▴' : '▾'}</span>
            </button>
            <button
              type="button"
              aria-label="Preview voice"
              title="Preview selected voice"
              disabled={!canPreview || !previewVoice || (!hasCustom && voiceId === 'original')}
              onClick={() => { void runPreview(committedTargetId, currentSelection(hasCustom ? 'custom' : 'preset'), true) }}
            >{glyphFor(committedTargetId)}</button>
          </div>
        </div>
      </div>
      {open && (
        <NarrationVoiceList
          listboxId={listboxId}
          voiceId={voiceId}
          hasCustom={hasCustom}
          highlightedId={highlightedId}
          categoryGroups={categoryGroups}
          canPreview={canPreview}
          hasPreviewFn={!!previewVoice}
          playingVoiceId={playingVoiceId}
          previewState={previewState}
          onHoverOption={handleHoverOption}
          onLeaveList={clearHoverTimer}
          onSelect={handleSelect}
          onPreviewPreset={(preset) => { void runPreview(preset.id, presetSelection(preset), true) }}
        />
      )}
    </div>
    <div className="stacked-control narration-custom-voice">
      <div className="narration-custom-header">
        <label htmlFor={customId}>Custom voice</label>
        <span className="narration-voice-actions">
          <button
            type="button"
            aria-label="Preview custom voice"
            title="Preview custom voice"
            disabled={!canPreview || !previewVoice || !hasCustom}
            onClick={() => { void runPreview(CUSTOM_TARGET, currentSelection('custom'), true) }}
          >{glyphFor(CUSTOM_TARGET)}</button>
          <button
            type="button"
            aria-label="Re-roll voice"
            title="Generate a fresh variation"
            disabled={!canPreview || !previewVoice || (!hasCustom && voiceId === 'original')}
            onClick={reroll}
          >↻</button>
        </span>
      </div>
      <textarea
        id={customId}
        aria-label="Custom voice"
        rows={5}
        maxLength={narrationCustomVoiceMaxLength}
        placeholder="Optional: describe a voice…"
        disabled={disabled}
        value={customVoicePrompt}
        style={{ width: '100%', minHeight: '6.8em', lineHeight: 1.35, resize: 'vertical', boxSizing: 'border-box' }}
        onChange={(event) => {
          stopPreview()
          onChange({ customVoicePrompt: event.target.value })
        }}
      />
    </div>
  </>
}
