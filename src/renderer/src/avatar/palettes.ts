import { rgb } from './mesh'

// Four inks per palette: primary, secondary, accent, metal or glow. A: alley, N: neon city, W: wizard school,
// C: circus.
// Wizard palettes never pair scarlet with gold, green with silver, blue with bronze or yellow with black as inks
// 0 and 1 (palettes.test.ts), so no palette reads as a house of the franchise the items must not copy.
export const palettes = {
  A1: ['brick-oat', '#8f3b2a', '#d8ccb0', '#e9a13b', '#8a8f96'],
  A2: ['tarp-blue', '#2f5d8a', '#c9c3b4', '#f05a16', '#9aa0a8'],
  A3: ['moss-rust', '#5b6b3a', '#b5532a', '#e8d9a8', '#7b6a58'],
  A4: ['asphalt-hazard', '#3a3d44', '#f2c21a', '#eef2f2', '#9aa0a8'],
  A5: ['denim-thread', '#3b5578', '#e58a2e', '#e9e2d0', '#b08a4a'],
  A6: ['newsprint', '#d9d4c7', '#4a4640', '#c23b2e', '#8a8f96'],
  N1: ['ink-cyan', '#15171d', '#3a3f4b', '#22e5ff', '#ff3fa4'],
  N2: ['ash-signal', '#6d7178', '#3a3d44', '#ff4a3d', '#ffd23a'],
  N3: ['night-lime', '#101a1c', '#24403c', '#b6ff3a', '#19d3c5'],
  N4: ['violet-amber', '#1c1530', '#4a3a78', '#ffb02e', '#b06bff'],
  N5: ['chrome-rose', '#c9ccd2', '#2a2d34', '#ff5d8f', '#5de1ff'],
  N6: ['rain-teal', '#0f2a30', '#1f5560', '#3df2c8', '#ffe27a'],
  W1: ['plum-pewter', '#4b2f5e', '#9aa0a6', '#e9d9b0', '#c08a3e'],
  W2: ['teal-cream', '#1f5a5e', '#efe6cf', '#c9793a', '#b89a5a'],
  W3: ['rust-slate', '#a5522d', '#4d5560', '#e8d6a6', '#8c8f94'],
  W4: ['moss-ochre', '#4f6136', '#c99a3a', '#efe6cf', '#7a5a34'],
  W5: ['midnight-rose', '#1e2547', '#c9788a', '#e9e2f2', '#c98f7a'],
  W6: ['charcoal-mint', '#33363b', '#9fd9c0', '#efe6cf', '#c08a3e'],
  W7: ['ink-parchment', '#2a2622', '#e6d8b5', '#7a2e3a', '#b89a5a'],
  W8: ['heather-bone', '#7a6a8a', '#e9e2d0', '#4f6136', '#9aa0a6'],
  C1: ['circus-primary', '#d8232f', '#f6f1e6', '#f5c02c', '#2a64c8'],
  C2: ['circus-candy', '#e64f9a', '#36b37e', '#ff8a1e', '#7a4fd0']
} as const satisfies Record<string, readonly [string, string, string, string, string]>
export type PaletteCode = keyof typeof palettes

export const luminance = (hex: string): number => {
  const [r, g, b] = rgb(hex)
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/** The palette an item starts in: its first listed one, unless that primary sits within 0.25 luminance of the
 * coat, so that no item vanishes into the fur; then the first listed palette that stands apart. */
export function coatAwarePalette(listed: readonly PaletteCode[], coat: string): PaletteCode | undefined {
  const apart = (code: PaletteCode): boolean => Math.abs(luminance(palettes[code][1]) - luminance(coat)) >= 0.25
  return listed.find(apart) ?? listed[0]
}
