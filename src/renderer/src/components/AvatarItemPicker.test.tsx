// @vitest-environment jsdom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { avatarItemPreview, previewAvatarItem, subscribeAvatarItemPreview } from '../model/avatar-item-preview'
import { AvatarItemPicker } from './AvatarItemPicker'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

type Item = 'none' | 'beanie' | 'crown' | 'halo' | 'horns'
const options = [
  { value: 'none', label: 'None' },
  { value: 'beanie', label: 'Knit Beanie' },
  { value: 'crown', label: 'Royal Crown' },
  { value: 'halo', label: 'Angel Halo' },
  { value: 'horns', label: 'Demon Horns' }
] as const satisfies readonly { value: Item; label: string }[]
const groups = [
  { label: 'Classic', ids: ['beanie', 'crown'] },
  { label: 'Angel & Demon', ids: ['halo', 'horns'] }
] as const

let container: HTMLDivElement | null = null
let root: Root | null = null

afterEach(() => {
  if (root) act(() => { root?.unmount() })
  root = null
  container?.remove()
  container = null
})

function mount(value: Item = 'beanie'): { onChoose: ReturnType<typeof vi.fn>; onPreview: ReturnType<typeof vi.fn>; host: HTMLDivElement } {
  const onChoose = vi.fn()
  const onPreview = vi.fn()
  const host = document.createElement('div')
  container = host
  document.body.appendChild(host)
  root = createRoot(host)
  act(() => {
    root?.render(<AvatarItemPicker<Item> label="Hat" value={value} options={options} groups={groups} onChoose={onChoose} onPreview={onPreview} />)
  })
  return { onChoose, onPreview, host }
}

function must<T>(found: T | null, what: string): T {
  if (found === null) throw new Error(`missing ${what}`)
  return found
}
const trigger = (host: HTMLElement): HTMLButtonElement => must(host.querySelector<HTMLButtonElement>('button[role="combobox"]'), 'trigger')
const filterBox = (host: HTMLElement): HTMLInputElement | null => host.querySelector<HTMLInputElement>('input[role="combobox"]')
const openFilter = (host: HTMLElement): HTMLInputElement => must(filterBox(host), 'filter box')
const option = (host: HTMLElement, value: string): HTMLElement => must(host.querySelector<HTMLElement>(`[role="option"][data-value="${value}"]`), value)
const visibleValues = (host: HTMLElement): string[] => Array.from(host.querySelectorAll<HTMLElement>('[role="option"]')).map((o) => o.dataset.value ?? '')

function key(target: Element, name: string): void {
  act(() => { target.dispatchEvent(new KeyboardEvent('keydown', { key: name, bubbles: true, cancelable: true })) })
}

function hover(target: Element): void {
  act(() => { target.dispatchEvent(new MouseEvent('mouseover', { bubbles: true })) })
}

function leaveList(host: HTMLElement): void {
  const list = host.querySelector('[role="listbox"]')
  act(() => { list?.dispatchEvent(new MouseEvent('mouseout', { bubbles: true, relatedTarget: document.body })) })
}

function type(input: HTMLInputElement, text: string): void {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')?.set?.bind(input)
  act(() => {
    setter?.(text)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
}

describe('AvatarItemPicker', () => {
  it('opens a grouped listbox on the chosen item with the filter box focused', () => {
    const { host } = mount()
    const button = trigger(host)
    expect(button.getAttribute('aria-expanded')).toBe('false')
    expect(button.textContent).toContain('Knit Beanie')
    act(() => { button.click() })
    expect(button.getAttribute('aria-expanded')).toBe('true')
    const list = host.querySelector('[role="listbox"]')
    expect(button.getAttribute('aria-controls')).toBe(list?.id)
    expect(Array.from(host.querySelectorAll('[role="group"]')).map((g) => g.textContent)).toEqual([
      'ClassicKnit BeanieRoyal Crown', 'Angel & DemonAngel HaloDemon Horns'
    ])
    const input = filterBox(host)
    expect(document.activeElement).toBe(input)
    expect(input?.getAttribute('aria-activedescendant')).toBe(option(host, 'beanie').id)
    expect(option(host, 'beanie').getAttribute('aria-selected')).toBe('true')
  })

  it('previews hovered items and restores the chosen one when the pointer leaves', () => {
    const { host, onPreview, onChoose } = mount()
    act(() => { trigger(host).click() })
    expect(onPreview).not.toHaveBeenCalled()
    hover(option(host, 'crown'))
    expect(onPreview).toHaveBeenLastCalledWith('crown')
    hover(option(host, 'halo'))
    expect(onPreview).toHaveBeenLastCalledWith('halo')
    expect(filterBox(host)?.getAttribute('aria-activedescendant')).toBe(option(host, 'halo').id)
    leaveList(host)
    expect(onPreview).toHaveBeenLastCalledWith(null)
    expect(onChoose).not.toHaveBeenCalled()
    expect(filterBox(host)).not.toBeNull()
  })

  it('previews the chosen item too while it is pointed at, so a sweep never drops the preview between items', () => {
    const { host, onPreview } = mount()
    act(() => { trigger(host).click() })
    hover(option(host, 'crown'))
    hover(option(host, 'beanie'))
    expect(onPreview.mock.calls.map(([item]) => item as string | null)).toEqual(['crown', null, 'beanie'])
    expect(option(host, 'beanie').className).toContain('is-active')
    leaveList(host)
    expect(onPreview).toHaveBeenLastCalledWith(null)
    // Nothing pointed at: the chosen item keeps the highlight and the arrow keys go on from it.
    expect(option(host, 'beanie').className).toContain('is-active')
    key(openFilter(host), 'ArrowDown')
    expect(onPreview).toHaveBeenLastCalledWith('crown')
  })

  it('previews with the arrow keys, chooses with Enter and returns focus to the button', () => {
    const { host, onPreview, onChoose } = mount()
    act(() => { trigger(host).focus() })
    key(trigger(host), 'ArrowDown')
    const input = openFilter(host)
    key(input, 'ArrowDown')
    expect(onPreview).toHaveBeenLastCalledWith('crown')
    key(input, 'ArrowDown')
    expect(onPreview).toHaveBeenLastCalledWith('halo')
    key(input, 'ArrowUp')
    expect(onPreview).toHaveBeenLastCalledWith('crown')
    key(input, 'Enter')
    expect(onChoose).toHaveBeenCalledWith('crown')
    expect(onPreview).toHaveBeenLastCalledWith(null)
    expect(filterBox(host)).toBeNull()
    expect(document.activeElement).toBe(trigger(host))
  })

  it('restores the chosen item on Escape without choosing', () => {
    const { host, onPreview, onChoose } = mount()
    act(() => { trigger(host).click() })
    key(openFilter(host), 'ArrowDown')
    expect(onPreview).toHaveBeenLastCalledWith('crown')
    key(openFilter(host), 'Escape')
    expect(onPreview).toHaveBeenLastCalledWith(null)
    expect(onChoose).not.toHaveBeenCalled()
    expect(filterBox(host)).toBeNull()
    expect(document.activeElement).toBe(trigger(host))
  })

  it('chooses a clicked item; clicking the chosen one only closes', () => {
    const { host, onChoose } = mount()
    act(() => { trigger(host).click() })
    act(() => { option(host, 'horns').click() })
    expect(onChoose).toHaveBeenCalledWith('horns')
    expect(document.activeElement).toBe(trigger(host))
    act(() => { trigger(host).click() })
    act(() => { option(host, 'beanie').click() })
    expect(onChoose).toHaveBeenCalledTimes(1)
  })

  it('filters by item and group name and moves the active item into the matches', () => {
    const { host, onPreview } = mount()
    act(() => { trigger(host).click() })
    const input = openFilter(host)
    type(input, 'demon')
    expect(visibleValues(host)).toEqual(['halo', 'horns'])
    expect(input.getAttribute('aria-activedescendant')).toBe(option(host, 'halo').id)
    expect(onPreview).toHaveBeenLastCalledWith('halo')
    type(input, 'crown')
    expect(visibleValues(host)).toEqual(['crown'])
    type(input, 'zzz')
    expect(visibleValues(host)).toEqual([])
    expect(host.textContent).toContain('No matching items')
    expect(input.hasAttribute('aria-activedescendant')).toBe(false)
    expect(onPreview).toHaveBeenLastCalledWith(null)
    key(input, 'Enter')
    expect(filterBox(host)).not.toBeNull()
  })

  it('closes and restores when focus leaves the picker', () => {
    const { host, onPreview } = mount()
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    act(() => { trigger(host).click() })
    hover(option(host, 'crown'))
    act(() => { outside.focus() })
    expect(filterBox(host)).toBeNull()
    expect(onPreview).toHaveBeenLastCalledWith(null)
    outside.remove()
  })

  it('lists options as they are when the slot has no groups', () => {
    const onChoose = vi.fn()
    container = document.createElement('div')
    document.body.appendChild(container)
    root = createRoot(container)
    act(() => {
      root?.render(<AvatarItemPicker label="Desk" value="gaming" options={[{ value: 'gaming', label: 'Gaming' }, { value: 'none', label: 'No Desk' }]}
        onChoose={onChoose} onPreview={vi.fn()} />)
    })
    act(() => { if (container) trigger(container).click() })
    expect(visibleValues(container)).toEqual(['gaming', 'none'])
    expect(container.querySelector('[role="group"]')).toBeNull()
  })
})

describe('avatar item preview', () => {
  it('publishes only the latest item once per animation frame', async () => {
    const listener = vi.fn()
    const unsubscribe = subscribeAvatarItemPreview(listener)
    for (const hat of ['beanie', 'crown', 'santa'] as const) previewAvatarItem('avatar-1', { hat })
    expect(listener).not.toHaveBeenCalled()
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(listener).toHaveBeenCalledTimes(1)
    expect(avatarItemPreview('avatar-1')).toEqual({ hat: 'santa' })
    expect(avatarItemPreview('avatar-2')).toBeNull()
    previewAvatarItem('avatar-1', null)
    await new Promise((resolve) => requestAnimationFrame(resolve))
    expect(avatarItemPreview('avatar-1')).toBeNull()
    unsubscribe()
  })
})
