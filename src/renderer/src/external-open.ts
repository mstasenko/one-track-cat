import { useCallback, useEffect, useRef, useState } from 'react'
import { useEditorStore } from './model/store'

const busyRetryMs = 500

/**
 * A video opened from the desktop replaces the whole project, and a project switch deletes the open project's Re-voice
 * audio and Undo history. So such an open waits while the workspace is busy, asks first while a project is open (or was
 * kept after a failed restore), and is taken from the main process only after the saved project was restored (until then
 * a project may still appear).
 * Of several waiting opens the newest wins, as the main process does: each one would replace the one before.
 */
export function useExternalOpen(initialized: boolean, busy: () => boolean): {
  asking: string | null
  confirm: () => void
  cancel: () => void
} {
  const [asking, setAsking] = useState<string | null>(null)
  const waiting = useRef<string | null>(null)
  const retry = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  const offer = useCallback((path: string): void => {
    waiting.current = path
    const step = (): void => {
      retry.current = undefined
      const next = waiting.current
      if (!next) return
      if (busy()) {
        retry.current = setTimeout(step, busyRetryMs)
        return
      }
      waiting.current = null
      const { session, keptProject } = useEditorStore.getState()
      if (session || keptProject) setAsking(next)
      else void useEditorStore.getState().loadVideo(next)
    }
    if (retry.current === undefined) step()
  }, [busy])

  useEffect(() => {
    const remove = window.otc.onOpenPath(offer)
    return () => {
      remove()
      clearTimeout(retry.current)
      retry.current = undefined
    }
  }, [offer])

  useEffect(() => {
    if (!initialized) return
    void window.otc.openReady().then((path) => { if (path) offer(path) }).catch(() => undefined)
  }, [initialized, offer])

  const confirm = useCallback((): void => {
    setAsking(null)
    if (asking) void useEditorStore.getState().loadVideo(asking)
  }, [asking])
  const cancel = useCallback((): void => { setAsking(null) }, [])
  return { asking, confirm, cancel }
}
