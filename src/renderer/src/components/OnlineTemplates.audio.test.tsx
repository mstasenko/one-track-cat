import { act } from 'react'
import { describe, expect, it, vi } from 'vitest'
import type { OnlineTemplate, TemplateSource } from '@shared/online-templates'
import type { AssetItem } from '@shared/types'
import { flush, importButton, installTemplatesApi, mount, mouseOver } from './online-templates-test-support'

const audioAsset: AssetItem = { type: 'audio', name: 'added.ogg', path: '/cache/added.ogg' }
const audioTemplate = (id: number, name = `Audio ${id}`): OnlineTemplate => ({
  id: String(id), source: 'wikimedia', name, type: 'audio', url: `https://upload.wikimedia.org/wikipedia/commons/a/b/${id}.ogg`
})
const api = installTemplatesApi(audioAsset)

describe('OnlineTemplates', () => {
  it('searches Wikimedia only for audio and previews/imports audio results', async () => {
    api.searchTemplates.mockImplementation((source: TemplateSource) =>
      source === 'wikimedia' ? Promise.resolve([audioTemplate(17), audioTemplate(18)]) : Promise.resolve([]))
    api.importTemplate.mockResolvedValue(audioAsset)
    const app = mount({ category: 'audio' })
    await act(async () => { await vi.advanceTimersByTimeAsync(350) })
    await flush()

    expect(api.searchTemplates).toHaveBeenCalledOnce()
    expect(api.searchTemplates).toHaveBeenCalledWith('wikimedia', 'audio', 'cat')
    const result = importButton(app, '17')
    const second = importButton(app, '18')
    expect(result.dataset.templateSource).toBe('wikimedia')
    expect(result.title).toContain('Online · Wikimedia Commons')
    const link = app.querySelector('.online-template-link')
    if (!(link instanceof HTMLButtonElement)) throw new Error('Wikimedia source link missing')
    expect(link.getAttribute('aria-label')).toBe('View source for Audio 17')

    // Keyboard flow: Preview button opens and focuses the first audio player.
    const previewBtn = app.querySelector<HTMLButtonElement>('button[aria-label="Preview Audio 17"]')
    if (!previewBtn) throw new Error('Audio 17 preview button missing')
    act(() => { previewBtn.focus(); previewBtn.click() })
    const previewCard = app.querySelector<HTMLElement>('.online-template-preview-audio')
    if (!previewCard) throw new Error('interactive audio preview card missing')
    const preview = previewCard.querySelector('audio')
    if (!(preview instanceof HTMLAudioElement)) throw new Error('online preview audio missing')
    expect(document.activeElement).toBe(preview)
    expect(preview.autoplay).toBe(true)
    expect(preview.loop).toBe(true)
    expect(preview.controls).toBe(true)
    expect(app.querySelector('.online-template-preview img')).toBeNull()

    // Hovering another result while Audio 17 owns focus must NOT replace Audio 17.
    act(() => { mouseOver(second) })
    expect(app.querySelector('.online-template-preview audio')).toBe(preview)

    // Delete / Space / ArrowRight on <audio controls> must NOT bubble to window shortcuts.
    const windowKey = vi.fn()
    window.addEventListener('keydown', windowKey)
    for (const key of ['Delete', ' ', 'ArrowRight']) {
      act(() => { preview.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })
    }
    expect(windowKey).not.toHaveBeenCalled()
    window.removeEventListener('keydown', windowKey)

    // Escape dismisses, releases media, and returns focus to the triggering preview button.
    const pause = vi.spyOn(preview, 'pause')
    act(() => { preview.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(pause).toHaveBeenCalled()
    expect(app.querySelector('.online-template-preview')).toBeNull()
    expect(document.activeElement).toBe(previewBtn)

    // Hover-only preview dismisses on window Escape without stealing focus.
    const other = document.createElement('button')
    document.body.append(other)
    other.focus()
    act(() => { mouseOver(result) })
    expect(app.querySelector('.online-template-preview audio')).not.toBeNull()
    act(() => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })) })
    expect(app.querySelector('.online-template-preview')).toBeNull()
    expect(document.activeElement).toBe(other)
    other.remove()

    // Moving pointer off row onto the interactive card retains the audio node; leaving releases after delay.
    act(() => { mouseOver(result) })
    const hoveredAudio = app.querySelector('.online-template-preview audio')
    const hoveredCard = app.querySelector<HTMLElement>('.online-template-preview-audio')
    if (!hoveredAudio || !hoveredCard) throw new Error('hovered audio preview missing')
    act(() => { result.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null })) })
    act(() => { vi.advanceTimersByTime(100) })
    act(() => { mouseOver(hoveredCard) })
    act(() => { vi.advanceTimersByTime(300) })
    expect(app.querySelector('.online-template-preview audio')).toBe(hoveredAudio)
    act(() => { hoveredCard.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: null })) })
    act(() => { vi.advanceTimersByTime(250) })
    expect(app.querySelector('.online-template-preview')).toBeNull()

    act(() => { link.click() })
    expect(api.openTemplatePage).toHaveBeenCalledWith('wikimedia', '17')
    act(() => { result.click() })
    await flush()
    expect(api.importTemplate).toHaveBeenCalledWith('wikimedia', '17')
  })
})
