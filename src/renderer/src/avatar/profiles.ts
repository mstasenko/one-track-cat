import { abs, bell, smooth } from './mesh'
import type { AvatarPose } from './types'

// Half-width, frontal depth, portrait and turned occipital depths. In
// profile the back of the skull runs into the neck below the ear root.
export const skull: readonly (readonly number[])[] = [
  [232, 6, 12, 14, 12], [238, 56, 55, 64, 35], [252, 100, 89, 107, 61], [283, 144, 121, 151, 94],
  [322, 171, 146, 175, 119], [365, 183, 161, 190, 138], [410, 190, 166, 197, 154], [448, 184, 158, 198, 166],
  [485, 171, 143, 190, 171], [513, 146, 140, 171, 162], [536, 104, 114, 127, 124], [550, 58, 75, 79, 79], [555, 1, 4, 4, 4]
]

// Dorsal nose line through the stop, leather, whisker pads and chin (v10 compact domestic profile).
export const sagittal: readonly (readonly number[])[] = [
  [232, 12, 0.008], [239, 57, 0.005], [256, 109, 0.004], [284, 151, 0.004], [314, 179, 0.004],
  [337, 195, 0.005], [354, 201, 0.005], [375, 201, 0.005], [390, 203, 0.006], [410, 214, 0.006],
  [427, 223, 0.006], [443, 226, 0.006], [457, 225, 0.005], [470, 222, 0.004], [484, 214, 0.005],
  [496, 208, 0.007], [511, 207, 0.007], [524, 202, 0.007], [537, 180, 0.006], [547, 146, 0.005], [553, 96, 0.002], [555, 4, 0]
]

export const chest: readonly (readonly number[])[] = [
  [396, 95, 85, -55], [482, 148, 122, -56], [548, 186, 151, -44], [602, 204, 165, -28],
  [670, 217, 180, -24], [743, 245, 196, -18], [821, 243, 181, -26], [880, 179, 148, -32], [909, 20, 19, -43]
]

// Center, half-width and sagittal axis. Preserve the fitted sections under hats.
export const ear: readonly (readonly number[])[] = [
  [0, 171, 0, 52], [0.034, 167, 14, 49], [0.135, 158, 29, 41], [0.32, 145, 48, 26],
  [0.54, 131, 61, 15], [0.71, 120, 61, 8], [0.84, 109, 56, 2], [1, 99, 41, 0]
]

// The exposed ear broadens toward the midline so the outer rim stays straight (v14).
export const exposedEar: readonly (readonly number[])[] = [
  [0, 171, 0, 52], [0.025, 165, 11, 50], [0.135, 154, 24, 47], [0.32, 137, 41, 42],
  [0.54, 116, 60, 37], [0.71, 105, 68, 23], [0.84, 100, 64, 7], [1, 99, 41, 0]
]

export const muzzle: readonly (readonly number[])[] = [
  [382, 204, 0.012], [399, 217, 0.011], [426, 239, 0.010], [441, 245, 0.009],
  [456, 240, 0.006], [473, 241, 0.009], [484, 238, 0.016], [491, 231, 0.029], [499, 234, 0.020],
  [511, 235, 0.012], [525, 229, 0.010], [537, 216, 0.008], [546, 190, 0.006], [552, 143, 0.003], [555, 4, 0]
]

export const pad = (x: number, y: number): number => bell((abs(x) - 35) / 35) * bell((y - 461) / 33)
// The W: each lobe is paired with its mirror so their slopes cancel at the philtrum; lipScallop is face()'s drop of the line.
export const lip = (x: number): number => 490 + 4.1 * (bell((x - 22) / 18) + bell((x + 22) / 18))
  - 3.75 * bell(x / 19.8) - 4 * smooth(24, 57, x)
export const lipScallop = (x: number): number => 8 * smooth(6, 28, x) * smooth(62, 29, x)

// Keep the light on the paired pads and a narrow shadow in the fold beneath them.
export function muzzleShade(x: number, y: number): number {
  const lobe = bell((abs(x) - 36) / 34)
  return 1 + 1.02 * lobe * bell((y - 469) / 26) - 0.68 * lobe * bell((y - 493) / 9)
    + 0.67 * bell(x / 39) * bell((y - 513) / 19)
}

// Limit the short fur along the lip to the opening, leaving full side cheeks.
export const lipFadeAt = (x: number, offset: number): number => bell(offset / 9) * smooth(54, 28, x)

export const oralSteps = 18

export const neutralPose: AvatarPose = {
  yawn: 0, curious: 0, coverMouth: 0, shy: 0, fluffScale: 1,
  desk: 'gaming', lighting: 'studio', hat: 'none', glasses: 'none', neckwear: 'none', pet: 'none', time: 0,
  mouseX: 0, mouseY: 0, bank: 0, click: 0, key: 0, nextKey: 0, reach: 0, press: 0, lift: 0, crane: 0,
  droneX: 0, droneY: 0, droneZ: 0, exclaim: 0, pupil: 0, open: 0, spread: 0, round: 0,
  blink: 0, blinkL: 0, blinkR: 0, hype: 0, wow: 0, sass: 0, brow: 0, earL: 0, earR: 0,
  gazeX: 0, gazeY: 0, yaw: 0, pitch: 0, roll: 0, breath: 0, bounce: 0, follow: 0
}
