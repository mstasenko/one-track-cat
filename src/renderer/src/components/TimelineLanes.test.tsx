import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Overlay } from '@shared/types'
import { defaultAvatarSettings } from '@shared/avatar-types'
import { createSession } from '../model/timeline'
import { Timeline } from './Timeline'
import { AssetPanel } from './AssetPanel'
import { EditorWorkspace } from './AppLayout'
import type { EditorState } from '../model/editor-state'

vi.mock('./useMediaUrl', () => ({ useMediaUrl: (path: string) => path ? `media:${path}` : '' }))
vi.mock('./Preview', () => ({ Preview: () => <div data-preview /> }))
vi.mock('./AvatarInspector', () => ({ AvatarInspector: () => <div data-avatar-inspector /> }))

const metadata = {
  path: '/source.mp4', name: 'source.mp4', size: 1, modifiedAt: 1, duration: 10,
  width: 320, height: 180, fps: 30, videoCodec: 'h264', hasAudio: true
}
const avatar: Overlay = {
  id: 'av', type: 'avatar', name: 'Cat Avatar', path: '/cat.jpg',
  start: 0, duration: 10, zIndex: 5, x: 0.7, y: 0.6, width: 0.25, height: 0.35, opacity: 1,
  avatar: { ...defaultAvatarSettings }
}
const narration: Overlay = {
  id: 'rv', type: 'audio', name: 'Re-voice', path: '/rv.m4a',
  start: 0, duration: 10, zIndex: 6, sourceIn: 0, volume: 1,
  narration: { draftId: 'n1', enabled: true, voiceId: 'original', subtitles: false }
}
const regularText: Overlay = {
  id: 'tx', type: 'text', name: 'Caption', text: 'Hi', fontFamily: 'Arial', fontSize: 10,
  color: '#fff', outlineColor: '#000', outlineWidth: 1, shadow: false, align: 'center',
  start: 2, duration: 2, zIndex: 2, x: 0.1, y: 0.1, width: 0.3, height: 0.1, opacity: 1
}

let root: Root | undefined
let container: HTMLDivElement | undefined

function mount(node: React.JSX.Element): HTMLDivElement {
  container = document.createElement('div')
  document.body.append(container)
  root = createRoot(container)
  act(() => { root?.render(node) })
  return container
}

beforeEach(() => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  Object.defineProperty(window, 'otc', {
    configurable: true,
    value: {
      getPathUrl: vi.fn().mockResolvedValue('media:/x'),
      narration: { status: vi.fn().mockResolvedValue({ available: false }) },
      onlineTemplates: { status: vi.fn().mockResolvedValue({ available: false }) }
    }
  })
})

afterEach(() => {
  if (root) act(() => { root?.unmount() })
  container?.remove()
  root = undefined
  container = undefined
  vi.restoreAllMocks()
})

describe('timeline dedicated lanes and clickable effects', () => {
  it('collapses the regular overlay lane when empty, avatar-only, re-voice-only, or hidden-subtitles-only', () => {
    const hiddenSubtitle: Overlay = {
      id: 'sub', type: 'text', name: 'Subtitle', text: 'Hi', fontFamily: 'Arial', fontSize: 10,
      color: '#fff', outlineColor: '#000', outlineWidth: 1, shadow: false, align: 'center',
      start: 0, duration: 2, zIndex: 9, x: 0.1, y: 0.8, width: 0.8, height: 0.1, opacity: 1,
      narrationId: 'n1'
    }
    const cases: { label: string; overlays: Overlay[]; avatarLane: boolean; narrationLane: boolean }[] = [
      { label: 'empty', overlays: [], avatarLane: false, narrationLane: false },
      { label: 'avatar-only', overlays: [avatar], avatarLane: true, narrationLane: false },
      { label: 're-voice-only', overlays: [narration], avatarLane: false, narrationLane: true },
      { label: 'hidden-subtitles-only', overlays: [narration, hiddenSubtitle], avatarLane: false, narrationLane: true }
    ]
    for (const fixture of cases) {
      const session = createSession(metadata)
      session.overlays = fixture.overlays
      const app = mount(
        <Timeline session={session} zoom={1} onZoom={vi.fn()} onSeek={vi.fn()}
          onSelectOverlay={vi.fn()} selectedFaceBlurId={null} onSelectFaceBlur={vi.fn()}
          onOverlayChange={vi.fn()} onOverlayGestureStart={vi.fn()} onOverlayGestureEnd={vi.fn()} onOverlayGestureCancel={vi.fn()} />
      )
      expect(app.querySelector('.overlay-track'), fixture.label).toBeNull()
      expect(Boolean(app.querySelector('.avatar-track[role="group"]')), fixture.label).toBe(fixture.avatarLane)
      expect(Boolean(app.querySelector('.narration-track[role="group"]')), fixture.label).toBe(fixture.narrationLane)
      act(() => { root?.unmount() })
      container?.remove()
      root = undefined
      container = undefined
    }
  })

  it('separates avatar and re-voice spans into slim lanes so regular overlays stay visible and clickable', () => {
    const empty = createSession(metadata)
    empty.overlays = [regularText]
    const appEmpty = mount(
      <Timeline session={empty} zoom={1} onZoom={vi.fn()} onSeek={vi.fn()}
        onSelectOverlay={vi.fn()} selectedFaceBlurId={null} onSelectFaceBlur={vi.fn()}
        onOverlayChange={vi.fn()} onOverlayGestureStart={vi.fn()} onOverlayGestureEnd={vi.fn()} onOverlayGestureCancel={vi.fn()} />
    )
    expect(appEmpty.querySelector('.overlay-track[role="group"]')).not.toBeNull()
    expect(appEmpty.querySelector('.avatar-track')).toBeNull()
    expect(appEmpty.querySelector('.narration-track')).toBeNull()
    act(() => { root?.unmount() })
    container?.remove()

    const session = createSession(metadata)
    session.overlays = [avatar, narration, regularText]
    session.selectedOverlayId = 'tx'
    const onSelectOverlay = vi.fn()
    const app = mount(
      <Timeline session={session} zoom={1} onZoom={vi.fn()} onSeek={vi.fn()}
        onSelectOverlay={onSelectOverlay} selectedFaceBlurId={null} onSelectFaceBlur={vi.fn()}
        onOverlayChange={vi.fn()} onOverlayGestureStart={vi.fn()} onOverlayGestureEnd={vi.fn()} onOverlayGestureCancel={vi.fn()} />
    )
    expect(app.querySelectorAll('.overlay-track .timeline-overlay')).toHaveLength(1)
    expect(app.querySelector('.overlay-track .timeline-overlay')?.textContent).toBe('Caption')
    expect(app.querySelector('.overlay-track .timeline-overlay .timeline-overlay-label')?.textContent).toBe('Caption')
    expect(app.querySelector('.overlay-track .timeline-overlay')?.getAttribute('data-type')).toBe('text')
    expect(app.querySelector('.overlay-track .timeline-overlay')?.getAttribute('aria-pressed')).toBe('true')
    expect(app.querySelector<HTMLButtonElement>('.overlay-track .timeline-overlay')?.style.backgroundColor).toBe('')
    expect(app.querySelector('.playhead')?.getAttribute('data-edge')).toBeNull()
    expect(app.querySelectorAll('.avatar-track .timeline-overlay')).toHaveLength(1)
    expect(app.querySelector('.avatar-track .timeline-overlay')?.textContent).toBe('Cat Avatar')
    expect(app.querySelector('.avatar-track .timeline-overlay')?.getAttribute('data-type')).toBe('avatar')
    expect(app.querySelector('.avatar-track .timeline-overlay')?.getAttribute('aria-pressed')).toBe('false')
    expect(app.querySelectorAll('.narration-track .timeline-overlay')).toHaveLength(1)
    expect(app.querySelector('.narration-track .timeline-overlay')?.textContent).toBe('Re-voice')
    expect(app.querySelector('.narration-track .timeline-overlay')?.getAttribute('data-type')).toBe('audio')

    const textButton = app.querySelector<HTMLButtonElement>('.overlay-track .timeline-overlay')
    act(() => { textButton?.click() })
    expect(onSelectOverlay).toHaveBeenCalledWith('tx')
  })

  it('switches straight from AvatarInspector to Focus Zoom and Speed when clicking timeline badges', () => {
    const session = createSession(metadata)
    const sourceId = session.sources[0]?.id ?? 's1'
    session.segments = [
      { id: 'a', sourceId, sourceStart: 0, sourceEnd: 4 },
      { id: 'b', sourceId, sourceStart: 4, sourceEnd: 8, playbackRate: 0.5 }
    ]
    session.focusZooms = [{ id: 'z1', start: 1, duration: 2, zoom: 2, focusX: 0.5, focusY: 0.5 }]
    session.overlays = [avatar]
    session.selectedOverlayId = 'av'

    const selectOverlay = vi.fn((id: string | null) => { session.selectedOverlayId = id })
    const setPlayhead = vi.fn((time: number) => { session.playhead = time })
    const onPlayingChange = vi.fn()
    const onSelectFaceBlur = vi.fn()
    const store = {
      assets: [], history: [], future: [], error: null, busy: null,
      selectOverlay, setPlayhead, updateOverlay: vi.fn(), removeSelectedOverlay: vi.fn(),
      setTextAnimation: vi.fn(), updateOverlayGesture: vi.fn(), beginOverlayGesture: vi.fn(),
      commitOverlayGesture: vi.fn(), cancelOverlayGesture: vi.fn(), addMark: vi.fn(), clearMark: vi.fn(),
      undo: vi.fn(), redo: vi.fn(), addFocusZoom: vi.fn(), removeFocusZoom: vi.fn(),
      nudgeShortFrame: vi.fn(), loadVideo: vi.fn(), openShort: vi.fn(), addText: vi.fn(),
      addAvatar: vi.fn(), addExternalMedia: vi.fn(), insertVideo: vi.fn(), addAsset: vi.fn(),
      showError: vi.fn(), setSpeed: vi.fn(), applyVideoTransition: vi.fn(), removeMarked: vi.fn(),
      insertFreeze: vi.fn(), removeFreeze: vi.fn(), insertReplay: vi.fn(), removeReplay: vi.fn(),
      removeFaceBlur: vi.fn()
    } as unknown as EditorState

    const renderWorkspace = (): React.JSX.Element => (
      <EditorWorkspace
        store={store} session={session} selected={session.selectedOverlayId ? avatar : null}
        selectedFaceBlur={null} selectedFaceBlurId={null} duration={12} playing zoom={1}
        exporting={false} resetting={false} renderedPreview={null} facePreviewing={false}
        onPlayingChange={onPlayingChange} onZoom={vi.fn()} onExport={vi.fn()} onStep={vi.fn()}
        onApplyFaceBlur={vi.fn()} onSelectFaceBlur={onSelectFaceBlur}
      />
    )
    const app = mount(renderWorkspace())
    expect(app.querySelector('[data-avatar-inspector]')).not.toBeNull()

    const zoomBtn = app.querySelector<HTMLButtonElement>('.focus-zoom-range')
    expect(zoomBtn?.tagName).toBe('BUTTON')
    act(() => { zoomBtn?.click() })
    act(() => { root?.render(renderWorkspace()) })
    expect(onPlayingChange).toHaveBeenCalledWith(false)
    expect(selectOverlay).toHaveBeenCalledWith(null)
    expect(setPlayhead).toHaveBeenCalledWith(1.05)
    expect(app.textContent).toContain('Focus Zoom')

    // Now click the ½× speed badge directly while Focus Zoom is open.
    const speedBtn = app.querySelector<HTMLButtonElement>('.speed-badge')
    expect(speedBtn?.tagName).toBe('BUTTON')
    act(() => { speedBtn?.click() })
    act(() => { root?.render(renderWorkspace()) })
    expect(setPlayhead).toHaveBeenCalledWith(4.05)
    expect(app.textContent).toContain('Changes the highlighted video moment.')
  })

  it('opens requestedEffect on fresh AssetPanel mount and clears it on Back', () => {
    const onClearRequestedEffect = vi.fn()
    const session = createSession(metadata)
    const app = mount(
      <AssetPanel
        assets={[]} session={session} category={null} onCategory={vi.fn()}
        onText={vi.fn()} onNew={vi.fn()} onInsert={vi.fn()} onAsset={vi.fn()} onError={vi.fn()}
        onSpeed={vi.fn()} onFocusPick={vi.fn()} onRemoveFocusZoom={vi.fn()}
        onFreeze={vi.fn()} onRemoveFreeze={vi.fn()} onReplay={vi.fn()} onRemoveReplay={vi.fn()}
        faceBlurs={[]} selectedFaceBlur={null} onSelectFaceBlur={vi.fn()}
        onApplyFaceBlur={vi.fn()} onRemoveFaceBlur={vi.fn()}
        requestedEffect={{ view: 'zoom', nonce: 1 }}
        onClearRequestedEffect={onClearRequestedEffect}
      />
    )
    expect(app.textContent).toContain('Focus Zoom')
    const back = [...app.querySelectorAll('button')].find((b) => b.textContent.includes('Back'))
    act(() => { back?.click() })
    expect(onClearRequestedEffect).toHaveBeenCalledOnce()
  })

  it('disables Add Avatar when an existing Cat Avatar overlaps the candidate span and enables it on a disjoint mark', () => {
    const base = createSession({ ...metadata, duration: 20 })
    const existing = { ...avatar, start: 0, duration: 10 }
    const render = (marks: number[], playhead: number) => (
      <AssetPanel
        assets={[]} session={{ ...base, overlays: [existing], marks, playhead }} category={null} onCategory={vi.fn()}
        onText={vi.fn()} onAvatar={vi.fn()} onNew={vi.fn()} onInsert={vi.fn()} onAsset={vi.fn()} onError={vi.fn()}
        onSpeed={vi.fn()} onFocusPick={vi.fn()} onRemoveFocusZoom={vi.fn()}
        onFreeze={vi.fn()} onRemoveFreeze={vi.fn()} onReplay={vi.fn()} onRemoveReplay={vi.fn()}
        faceBlurs={[]} selectedFaceBlur={null} onSelectFaceBlur={vi.fn()}
        onApplyFaceBlur={vi.fn()} onRemoveFaceBlur={vi.fn()}
      />
    )
    const app = mount(render([], 0))
    const btn = (): HTMLButtonElement => {
      const found = [...app.querySelectorAll('button')].find((b) => b.textContent === 'Avatar')
      if (!found) throw new Error('Avatar button missing')
      return found
    }
    expect(btn().disabled).toBe(true)
    expect(btn().title).toBe('A Cat Avatar already covers this section')

    act(() => { root?.render(render([5, 15], 10)) })
    expect(btn().disabled).toBe(true)

    act(() => { root?.render(render([10], 15)) })
    expect(btn().disabled).toBe(false)
    expect(btn().title).toBe('Add 3D Cat Avatar')
  })
})
