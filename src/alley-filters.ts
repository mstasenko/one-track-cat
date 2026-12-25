import { isAlleyTransition, alleyGrid } from './alley-transitions'
import { alleyExpressions } from './alley-expressions'

export function alleySources(effect: string, tag: string, fps: number, duration: number, width: number, height: number) {
  if (!isAlleyTransition(effect)) return null
  if (![fps, duration, width, height].every(n => Number.isFinite(n) && n > 0)) throw new RangeError('Invalid transition inputs')
  const [w, h] = alleyGrid(width / height)
  const c = alleyExpressions(effect, fps * duration, w, h)
  const source = `color=c=black:s=${w}x${h}:r=${fps}:d=${(duration + 1 / fps).toFixed(6)}`
  const fields = `${source},format=gbrp,geq=r='${c.mask}':g='${c.key}':b='${c.a}'`
  const rgb = `scale=${w}:${h}:in_range=full:out_range=full,format=gbrp,lutrgb=r='${c.r}':g='${c.g}':b='${c.b}'`
  return [
    `${fields},extractplanes=r+g+b[${tag}mask][${tag}key][${tag}alpha]`,
    `[${tag}key]${rgb},format=gbrap[${tag}rgb]`,
    `[${tag}rgb][${tag}alpha]alphamerge[${tag}glow]`
  ]
}

export function alleyTransitionFilters(
  effect: string, outgoingInput: string, incomingInput: string, outgoing: string,
  mixed: string, fps: number, duration: number, width: number, height: number
): string[] | null {
  const tag = outgoing + 'alley'
  const sources = alleySources(effect, tag, fps, duration, width, height)
  if (!sources) return null
  const scale = `scale=${width}:${height}:flags=neighbor`
  return [
    ...sources,
    `${incomingInput}format=yuva420p[${tag}B]`,
    `[${tag}mask]${scale},format=gray[${tag}M]`,
    `[${tag}B][${tag}M]alphamerge[${tag}I]`,
    `${outgoingInput}[${tag}I]overlay=shortest=1:format=yuv420[${tag}base]`,
    `[${tag}glow]${scale}:out_range=tv,format=yuva420p[${tag}L]`,
    `[${tag}base][${tag}L]overlay=shortest=1:format=yuv420,format=yuv420p${mixed}`
  ]
}
