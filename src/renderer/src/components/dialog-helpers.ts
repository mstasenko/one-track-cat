export function formatEta(seconds: number | null | undefined): string {
  if (seconds === null || seconds === undefined || !Number.isFinite(seconds) || seconds < 0) return 'Estimating time remaining…'
  if (seconds < 1) return 'Less than a second remaining'
  const rounded = Math.ceil(seconds)
  if (rounded < 60) return `${rounded}s remaining`
  const minutes = Math.floor(rounded / 60)
  const remainder = rounded % 60
  return remainder === 0 ? `${minutes}m remaining` : `${minutes}m ${remainder}s remaining`
}

/** Returns focus to the element that opened a dialog, if it is still in the document. */
export function restoreFocus(target: HTMLElement | null): void {
  if (!target?.isConnected) return
  try {
    target.focus({ preventScroll: true })
  } catch {
    target.focus()
  }
}

/** An Error's own message, empty included: callers show their plain text when it is blank. */
export function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}
