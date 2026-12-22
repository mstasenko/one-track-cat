import type { NarrationVoicePreset } from '@shared/narration-api'

export interface VoiceOptionItem {
  id: string
  preset?: NarrationVoicePreset
}

interface NarrationVoiceListProps {
  listboxId: string
  voiceId: string
  hasCustom: boolean
  highlightedId: string
  categoryGroups: readonly [string, NarrationVoicePreset[]][]
  canPreview: boolean
  hasPreviewFn: boolean
  playingVoiceId: string | null
  previewState: 'idle' | 'loading' | 'playing'
  onHoverOption: (item: VoiceOptionItem) => void
  onLeaveList: () => void
  onSelect: (id: string) => void
  onPreviewPreset: (preset: NarrationVoicePreset) => void
}

function previewGlyph(active: boolean, previewState: 'idle' | 'loading' | 'playing'): string {
  if (!active) return '▶'
  return previewState === 'loading' ? '…' : '■'
}

function rowClasses(highlighted: boolean, active: boolean): string {
  return ['narration-voice-option', highlighted && 'is-highlighted', active && 'is-playing'].filter(Boolean).join(' ')
}

function renderPresetRow(
  preset: NarrationVoicePreset,
  props: NarrationVoiceListProps
): React.JSX.Element {
  const isSelected = preset.id === props.voiceId && !props.hasCustom
  const isActivePreview = props.playingVoiceId === preset.id && props.previewState !== 'idle'
  return (
    <div
      key={preset.id}
      role="option"
      aria-selected={isSelected}
      data-voice-id={preset.id}
      className={rowClasses(preset.id === props.highlightedId, isActivePreview)}
      title={preset.tagline}
      onMouseEnter={() => props.onHoverOption({ id: preset.id, preset })}
      onClick={() => props.onSelect(preset.id)}
    >
      <span className="narration-voice-option-text">
        <span className="narration-voice-option-name">
          {preset.name}{isActivePreview ? ' ♪' : ''}
        </span>
        <span className="narration-voice-option-tagline">{preset.tagline}</span>
      </span>
      <button
        type="button"
        className="narration-voice-inline-preview"
        aria-label={`Preview ${preset.name}`}
        title={`Preview ${preset.name}`}
        tabIndex={-1}
        disabled={!props.canPreview || !props.hasPreviewFn}
        onClick={(event) => {
          event.stopPropagation()
          props.onPreviewPreset(preset)
        }}
      >{previewGlyph(isActivePreview, props.previewState)}</button>
    </div>
  )
}

export function NarrationVoiceList(props: NarrationVoiceListProps): React.JSX.Element {
  const originalSelected = props.voiceId === 'original' && !props.hasCustom
  return (
    <div
      id={props.listboxId}
      role="listbox"
      aria-label="Voice list"
      className="narration-voice-popover"
      onMouseLeave={props.onLeaveList}
    >
      <div
        role="option"
        aria-selected={originalSelected}
        data-voice-id="original"
        className={`narration-voice-option${props.highlightedId === 'original' ? ' is-highlighted' : ''}`}
        onMouseEnter={() => props.onHoverOption({ id: 'original' })}
        onClick={() => props.onSelect('original')}
      >
        <span className="narration-voice-option-text">
          <span className="narration-voice-option-name">Original speaker</span>
        </span>
      </div>
      {props.categoryGroups.map(([category, items]) => (
        <div key={category} role="group" aria-label={category}>
          <div className="narration-voice-group">{category}</div>
          {items.map((preset) => renderPresetRow(preset, props))}
        </div>
      ))}
    </div>
  )
}
