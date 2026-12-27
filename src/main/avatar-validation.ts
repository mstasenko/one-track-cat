import { avatarItem } from '../avatar-items'
import {
  avatarCanvasExpansion,
  avatarDesks,
  avatarGlasses,
  avatarHats,
  avatarLightings,
  avatarNeckwear,
  avatarPets,
  avatarPresences,
  avatarSpeechModes,
  defaultAvatarSettings,
  type AvatarNeckwear
} from '../avatar-types'
import { currentId } from '../renamed-ids'
import { mediaAnimationPresets } from '../types'
import { number, oneOf, record, text, type UnknownRecord } from './validation-values'

function optionalNumberRange(value: unknown, label: string, minimum: number, maximum: number): void {
  if (value !== undefined) number(value, label, minimum, maximum)
}

export function validateAvatarSettings(value: unknown): void {
  const input = record(value, 'Avatar settings')
  // Settings are validated in place and kept, so renamed ids are replaced in place (as the desk fallback below).
  // A project from a newer version may name an item or lighting this one lacks: it gets the default (none, or the
  // default lighting), not an error. Only strings fall back; any other value is malformed and fails.
  // Pets were worn in the hat slot until they got their own: a stored pet hat moves to the pet slot and the hat becomes
  // none, so the look is kept and saves back in the new form. Settings without a pet field have no pet.
  const hat = currentId(input.hat)
  if (typeof hat === 'string' && avatarItem(hat)?.slot === 'pet') {
    input.pet = hat
    input.hat = 'none'
  }
  input.pet ??= 'none'
  const fields = { hat: avatarHats, glasses: avatarGlasses, neckwear: avatarNeckwear, pet: avatarPets, lighting: avatarLightings }
  for (const [key, ids] of Object.entries(fields) as [keyof typeof fields, readonly string[]][]) {
    const id = currentId(input[key])
    input[key] = typeof id === 'string' && !ids.includes(id) ? defaultAvatarSettings[key] : id
    oneOf(input[key], ids, `Avatar ${key}`)
  }
  // The same for a desk style, here for any value: it gets the gaming desk.
  if (!(avatarDesks as readonly unknown[]).includes(input.desk)) input.desk = 'gaming'
  number(input.expressionStrength, 'Expression strength', 0, 1.5)
  number(input.headMotion, 'Head motion', 0, 1.5)
  number(input.pawReactivity, 'Paw reactivity', 0, 1.5)
  number(input.fluffiness, 'Fur fluffiness', 0.5, 1.5)
  if (input.speechMode !== undefined) oneOf(input.speechMode, avatarSpeechModes, 'Avatar speech mode')
  if (input.presence !== undefined) {
    if (typeof input.presence === 'string' && !(avatarPresences as readonly string[]).includes(input.presence)) {
      input.presence = 'steady'
    }
    oneOf(input.presence, avatarPresences, 'Avatar presence')
  }
  if (input.droneSeed !== undefined) {
    number(input.droneSeed, 'Drone seed', 0, 0xffffffff)
    if (!Number.isInteger(input.droneSeed)) throw new Error('Drone seed must be an integer')
  }
}

export function validateAvatarVisual(input: UnknownRecord): void {
  const hasRendered = typeof input.renderedVideoPath === 'string' && input.renderedVideoPath.length > 0
  const rawAvatar = input.avatar && typeof input.avatar === 'object' ? input.avatar as UnknownRecord : undefined
  const neckwear: AvatarNeckwear = hasRendered && typeof rawAvatar?.neckwear === 'string' &&
    (avatarNeckwear as readonly string[]).includes(rawAvatar.neckwear)
    ? rawAvatar.neckwear as AvatarNeckwear
    : 'none'
  const exp = avatarCanvasExpansion(neckwear)
  const scaleW = 1 + 2 * exp.xPad
  const scaleH = 1 + exp.topPad
  const width = number(input.width, 'Overlay width', 0.001 * scaleW, scaleW)
  const height = number(input.height, 'Overlay height', 0.001 * scaleH, scaleH)
  const baseWidth = width / scaleW
  const baseHeight = height / scaleH
  const slack = exp.xPad > 0 || exp.topPad > 0 ? 0.001 : 0
  const x = number(input.x, 'Overlay x', -baseWidth * exp.xPad - slack, 1)
  const y = number(input.y, 'Overlay y', -baseHeight * exp.topPad - slack, 1)
  const baseX = x + baseWidth * exp.xPad
  const baseY = y + baseHeight * exp.topPad
  if (baseX < -slack || baseY < -slack || baseX + baseWidth > 1.001 || baseY + baseHeight > 1.001) {
    throw new Error('Overlay geometry is outside the frame')
  }
  number(input.opacity, 'Overlay opacity', 0, 1)
}

export function validateAvatarOverlay(input: UnknownRecord, timelineDuration: number): void {
  text(input.path, 'Avatar portrait path')
  if (input.sourceIn !== undefined) throw new Error('Avatar overlays cannot define sourceIn')
  const start = typeof input.start === 'number' ? input.start : 0
  const duration = typeof input.duration === 'number' ? input.duration : 0
  if (start + duration > timelineDuration + 0.001) {
    throw new Error('Avatar overlay extends past the timeline')
  }
  validateAvatarSettings(input.avatar)
  if (input.animation !== undefined) oneOf(input.animation, mediaAnimationPresets, 'Avatar animation')
  optionalNumberRange(input.animationDuration, 'Animation duration', 0, 5)
  optionalNumberRange(input.animationFadeIn, 'Animation fade in', 0, 5)
  optionalNumberRange(input.animationFadeOut, 'Animation fade out', 0, 5)
  if (input.renderedVideoPath !== undefined) {
    const rendered = text(input.renderedVideoPath, 'Rendered avatar video path')
    if (!rendered.toLowerCase().endsWith('.webm')) throw new Error('Rendered avatar video must be a WebM file')
  }
}
