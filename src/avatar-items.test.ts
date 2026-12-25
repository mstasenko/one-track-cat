import { describe, expect, it } from 'vitest'
import { avatarItem, avatarItemFit, avatarItems, avatarSlotGroups, avatarSlotIds, avatarSlotOptions, type AvatarItemSlot } from './avatar-items'

const slots: readonly AvatarItemSlot[] = ['hat', 'glasses', 'neckwear', 'pet']

describe('avatar item catalogue', () => {
  it('holds unique kebab-case ids and unique labels per slot', () => {
    const ids = avatarItems.map((item) => item.id)
    expect(new Set(ids).size).toBe(ids.length)
    for (const id of ids) expect(id).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/)
    expect(ids).not.toContain('none')
    for (const slot of slots) {
      const labels = avatarItems.filter((item) => item.slot === slot).map((item) => item.label)
      expect(new Set(labels).size).toBe(labels.length)
      for (const label of labels) expect(label.trim()).toBe(label)
    }
  })

  it('gives each new theme group an id prefix of its own', () => {
    // The shipped Wizard Club group already uses wizard-; the newer school items must stay apart from it.
    const themes = { 'Alley Cat': 'alley-', 'Neon City': 'neon-', 'Wizard School': 'school-', Circus: 'circus-' } as const
    for (const item of avatarItems) {
      for (const [group, prefix] of Object.entries(themes)) expect(item.group === group).toBe(item.id.startsWith(prefix))
    }
  })

  it('keeps slot-specific fits in the slot whose code reads them', () => {
    // Floating hats are read from the hat only, packs and canvas expansion from the neckwear only, grounded from the pet.
    for (const item of avatarItems) {
      const fit = avatarItemFit(item.id)
      if (fit === 'pack' || 'expand' in item) expect(item.slot).toBe('neckwear')
      if (fit !== 'worn' && fit !== 'pack') expect(item.slot).toBe('hat')
      if ('ears' in item) expect([item.slot, fit === 'floating']).toEqual(['hat', false])
      if ('face' in item) expect(item.slot).toBe('glasses')
      if ('grounded' in item) expect(item.slot).toBe('pet')
    }
    expect(avatarItemFit('none')).toBe('worn')
    expect(avatarItem('no-such-item')).toBeUndefined()
  })

  it('derives ids, options and picker groups from the rows in catalogue order', () => {
    for (const slot of slots) {
      const rows = avatarItems.filter((item) => item.slot === slot)
      expect(avatarSlotIds(slot)).toEqual(['none', ...rows.map((item) => item.id)])
      expect(avatarSlotOptions(slot)).toEqual([{ value: 'none', label: 'None' }, ...rows.map((item) => ({ value: item.id, label: item.label }))])
      const groups = avatarSlotGroups(slot)
      expect(groups.flatMap((group) => group.ids).sort()).toEqual(rows.map((item) => item.id).sort())
      for (const group of groups) expect(group.ids.every((id) => avatarItem(id)?.group === group.label)).toBe(true)
    }
  })
})
