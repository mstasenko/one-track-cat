import {
  avatarDesks,
  avatarGlasses,
  avatarHats,
  avatarLightings,
  avatarNeckwear,
  avatarSpeechModes
} from '../avatar-types'
import { mediaAnimationPresets } from '../types'
import { number, oneOf, record, text, type UnknownRecord } from './validation-values'

function optionalNumberRange(value: unknown, label: string, minimum: number, maximum: number): void {
  if (value !== undefined) number(value, label, minimum, maximum)
}

export function validateAvatarSettings(value: unknown): void {
  const input = record(value, 'Avatar settings')
  oneOf(input.hat, avatarHats, 'Avatar hat')
  oneOf(input.glasses, avatarGlasses, 'Avatar glasses')
  oneOf(input.neckwear, avatarNeckwear, 'Avatar neckwear')
  oneOf(input.desk, avatarDesks, 'Avatar desk')
  oneOf(input.lighting, avatarLightings, 'Avatar lighting')
  number(input.expressionStrength, 'Expression strength', 0, 1.5)
  number(input.headMotion, 'Head motion', 0, 1.5)
  number(input.pawReactivity, 'Paw reactivity', 0, 1.5)
  number(input.fluffiness, 'Fur fluffiness', 0.5, 1.5)
  if (input.speechMode !== undefined) oneOf(input.speechMode, avatarSpeechModes, 'Avatar speech mode')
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
