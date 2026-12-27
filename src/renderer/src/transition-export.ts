import { createTransitionRunner, type TransitionRunner } from '@shared/transitions/runner'
import type { TransitionFrameRequest } from '@shared/types'

let state: { gl: WebGL2RenderingContext; runner: TransitionRunner } | undefined
let idle: ReturnType<typeof setTimeout> | undefined
// The targets and planes of a 4K join hold about 67 MiB: they go back once exports stop asking for frames.
const idleReleaseMs = 30_000

function release(): void {
  clearTimeout(idle)
  idle = undefined
  if (!state) return
  state.runner.dispose()
  if (!state.gl.isContextLost()) state.gl.getExtension('WEBGL_lose_context')?.loseContext()
  state = undefined
}

/**
 * Draws one export frame of a runner transition with the same runner as the preview. Driven by main's frame requests,
 * not by timers or animation frames, so a hidden or minimised window keeps exporting.
 */
export function renderTransitionFrame(frame: TransitionFrameRequest): Uint8Array {
  if (!state || state.gl.isContextLost()) {
    if (state) release()
    const gl = document.createElement('canvas').getContext('webgl2', { antialias: false, depth: false })
    if (!gl) throw new Error('WebGL2 is unavailable, so this transition cannot be exported')
    state = { gl, runner: createTransitionRunner(gl) }
  }
  clearTimeout(idle)
  idle = setTimeout(release, idleReleaseMs)
  return state.runner.renderExport(frame.effect, frame.progress, frame.width, frame.height, frame.pictures)
}
