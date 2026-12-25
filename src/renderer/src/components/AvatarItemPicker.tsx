import { useEffect, useId, useMemo, useRef, useState } from 'react'
import type { AvatarOption } from '@shared/avatar-types'

export interface AvatarItemGroup<T extends string> {
  label: string
  ids: readonly T[]
}

interface Section<T extends string> {
  label: string | null
  items: readonly AvatarOption<T>[]
}

interface AvatarItemPickerProps<T extends string> {
  label: string
  value: T
  options: readonly AvatarOption<T>[]
  /** Wardrobe slots list 'none' first and then their item groups; slots without groups list `options` as they are. */
  groups?: readonly AvatarItemGroup<T>[]
  onChoose: (value: T) => void
  /** The item to show on the avatar while it is pointed at (the chosen one too), or `null` when none is. */
  onPreview: (value: T | null) => void
}

function reveal(element: Element | null | undefined): void {
  if (element && typeof element.scrollIntoView === 'function') element.scrollIntoView({ block: 'nearest' })
}

function pickerSections<T extends string>(options: readonly AvatarOption<T>[], groups?: readonly AvatarItemGroup<T>[]): Section<T>[] {
  if (!groups) return [{ label: null, items: options }]
  const byValue = new Map(options.map((option) => [option.value, option]))
  const none = byValue.get('none' as T) ?? { value: 'none' as T, label: 'None' }
  return [
    { label: null, items: [none] },
    ...groups.map((group) => ({ label: group.label, items: group.ids.map((id) => byValue.get(id) ?? { value: id, label: id }) }))
  ]
}

/** A group whose name matches keeps all its items, so "neon" lists the whole Neon City group. */
function filterSections<T extends string>(sections: readonly Section<T>[], query: string): Section<T>[] {
  const needle = query.trim().toLowerCase()
  if (!needle) return [...sections]
  return sections.flatMap((section) => {
    if (section.label?.toLowerCase().includes(needle)) return [section]
    const items = section.items.filter((item) => item.label.toLowerCase().includes(needle))
    return items.length > 0 ? [{ ...section, items }] : []
  })
}

export function AvatarItemPicker<T extends string>({
  label, value, options, groups, onChoose, onPreview
}: AvatarItemPickerProps<T>): React.JSX.Element {
  const id = useId()
  const listId = `${id}-list`
  const triggerRef = useRef<HTMLButtonElement>(null)
  const filterRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const previewRef = useRef(onPreview)
  const [open, setOpen] = useState(false)
  const [query, setQuery] = useState('')
  // The item the pointer or the arrow keys point at; none (`null`) leaves the chosen one highlighted and the cat as it is.
  const [active, setActive] = useState<T | null>(null)

  const sections = useMemo(() => pickerSections(options, groups), [options, groups])
  const indexOf = useMemo(() => new Map(sections.flatMap((section) => section.items).map((item, index) => [item.value, index])), [sections])
  const visible = useMemo(() => filterSections(sections, query), [sections, query])
  const items = visible.flatMap((section) => section.items)
  const optionId = (item: T): string => `${id}-option-${String(indexOf.get(item))}`
  const labelOf = (item: T): string => options.find((option) => option.value === item)?.label ?? item
  const shown = active ?? value
  const shownListed = items.some((item) => item.value === shown)

  useEffect(() => { previewRef.current = onPreview }, [onPreview])

  // The preview follows the pointed-at option, the chosen one included, so a sweep across the list never drops the cat
  // between items; any change, closing or unmounting first restores the chosen item.
  useEffect(() => {
    if (!open || active === null) return
    previewRef.current(active)
    return () => { previewRef.current(null) }
  }, [open, active])

  useEffect(() => {
    if (!open) return
    filterRef.current?.focus()
    reveal(listRef.current?.querySelector('[aria-selected="true"]'))
  }, [open])

  const openList = (): void => {
    setQuery('')
    setActive(null)
    setOpen(true)
  }

  const close = (restoreFocus: boolean): void => {
    setOpen(false)
    if (restoreFocus) triggerRef.current?.focus()
  }

  const choose = (item: T): void => {
    close(true)
    if (item !== value) onChoose(item)
  }

  const moveTo = (item: AvatarOption<T> | undefined): void => {
    if (!item) return
    setActive(item.value)
    reveal(document.getElementById(optionId(item.value)))
  }

  const filter = (next: string): void => {
    setQuery(next)
    const matches = filterSections(sections, next).flatMap((section) => section.items)
    if (!matches.some((item) => item.value === shown)) setActive(matches[0]?.value ?? null)
  }

  const onFilterKey = (event: React.KeyboardEvent): void => {
    const at = items.findIndex((item) => item.value === shown)
    if (event.key === 'ArrowDown') moveTo(items[Math.min(items.length - 1, at + 1)])
    else if (event.key === 'ArrowUp') moveTo(items[Math.max(0, at - 1)])
    else if (event.key === 'Enter' && shownListed) choose(shown)
    else if (event.key === 'Escape') close(true)
    else return
    event.preventDefault()
    event.stopPropagation()
  }

  const onTriggerKey = (event: React.KeyboardEvent): void => {
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return
    // Arrow keys belong to the picker here, not to the app's playhead shortcuts.
    event.preventDefault()
    event.stopPropagation()
    if (!open) openList()
  }

  const optionAt = (target: EventTarget): T | null => {
    const item = target instanceof Element ? target.closest<HTMLElement>('[role="option"]')?.dataset.value : undefined
    return item !== undefined && indexOf.has(item as T) ? item as T : null
  }

  const onBlur = (event: React.FocusEvent<HTMLDivElement>): void => {
    if (open && !event.currentTarget.contains(event.relatedTarget)) close(false)
  }

  const renderItems = (list: readonly AvatarOption<T>[]): React.JSX.Element[] => list.map((item) => (
    <div
      key={item.value}
      id={optionId(item.value)}
      role="option"
      aria-selected={item.value === value}
      data-value={item.value}
      className={`avatar-item-option${item.value === shown ? ' is-active' : ''}`}
    >{item.label}</div>
  ))

  return (
    <div className="avatar-item-field" onBlur={onBlur}>
      <div className="control-row">
        <span>{label}</span>
        <button
          ref={triggerRef}
          type="button"
          role="combobox"
          aria-label={label}
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          className="avatar-item-trigger"
          onClick={() => { if (open) close(true); else openList() }}
          onKeyDown={onTriggerKey}
        >
          <span className="avatar-item-trigger-label">{labelOf(value)}</span>
          <span aria-hidden="true" className="avatar-item-chevron">{open ? '▴' : '▾'}</span>
        </button>
      </div>
      {open && (
        <div className="avatar-item-popover">
          <input
            ref={filterRef}
            type="text"
            role="combobox"
            aria-label={`Filter ${label} items`}
            aria-expanded="true"
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={shownListed ? optionId(shown) : undefined}
            placeholder="Filter…"
            spellCheck={false}
            value={query}
            onChange={(event) => filter(event.target.value)}
            onKeyDown={onFilterKey}
          />
          {/* mousedown keeps focus in the filter box, so a click on an option does not close the list first. */}
          <div
            ref={listRef}
            id={listId}
            role="listbox"
            aria-label={label}
            className="avatar-item-list"
            onMouseDown={(event) => event.preventDefault()}
            onMouseOver={(event) => { const item = optionAt(event.target); if (item !== null) setActive(item) }}
            onMouseLeave={() => setActive(null)}
            onClick={(event) => { const item = optionAt(event.target); if (item !== null) choose(item) }}
          >
            {visible.map((section, index) => section.label === null ? renderItems(section.items) : (
              <div key={section.label} role="group" aria-labelledby={`${id}-group-${String(index)}`}>
                <div id={`${id}-group-${String(index)}`} role="presentation" className="avatar-item-group">{section.label}</div>
                {renderItems(section.items)}
              </div>
            ))}
          </div>
          {items.length === 0 && <p className="avatar-item-empty">No matching items</p>}
        </div>
      )}
    </div>
  )
}
