/**
 * Cancel requests for a job id that must outlive its child processes. An export runs probes, model preparation and
 * several encode attempts under one id; a Cancel that lands while none of them holds the id stops the next one.
 * A module of its own, not JobManager state, so the face process and the exporter read the same latch.
 */
interface Latch { cancelled: boolean; onCancel?: () => void }

const latches = new Map<string, Latch>()

export const cancelLatches = {
  register(id: string, onCancel?: () => void): void {
    // The export registers first; upscale spans register again to add their marker writer. A Cancel taken before stays.
    latches.set(id, { cancelled: cancelLatches.isCancelled(id), onCancel })
  },
  clear(id: string): void {
    latches.delete(id)
  },
  isCancelled(id: string): boolean {
    return Boolean(latches.get(id)?.cancelled)
  },
  /** True when a latch holds the id: the Cancel is accepted even if no child runs right now. */
  trigger(id: string): boolean {
    const latch = latches.get(id)
    if (!latch) return false
    if (!latch.cancelled) {
      latch.cancelled = true
      try { latch.onCancel?.() } catch { /* Best-effort cooperative marker write. */ }
    }
    return true
  }
}

export function throwIfLatchCancelled(id: string): void {
  if (cancelLatches.isCancelled(id)) throw new Error('Job cancelled')
}
