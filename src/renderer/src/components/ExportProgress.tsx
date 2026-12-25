import { useState } from 'react'
import type { JobProgress } from '@shared/types'
import { formatEta } from './dialog-helpers'

function activeExportJob(job: JobProgress | null): JobProgress | null {
  return job?.kind === 'export' && (job.state === 'queued' || job.state === 'running') ? job : null
}

function progressMessage(job: JobProgress | null): string {
  const message = job?.message ?? 'Preparing export…'
  if (job?.phase !== 'encoding' || !/^\d+%$/.test(message)) return message
  const hardware = job.encodingHardwareLabel ?? job.hardwareLabel
  return hardware ? `Encoding video using ${hardware}: ${message}` : `Encoding video: ${message}`
}

function progressPhase(job: JobProgress | null): string {
  const message = job?.message.toLowerCase() ?? ''
  // A cached row is still in the masking phase, but it is not an inference
  // phase. Keep the status truthful when the worker has supplied both fields.
  if (message.includes('cached face analysis')) return 'Applying cached face analysis'
  if (message.includes('detecting faces')) return 'Detecting faces'
  switch (job?.phase) {
    case 'queued': return 'Queued'
    case 'starting': return 'Starting'
    case 'preparing': return 'Preparing'
    case 'masking': return 'Masking faces'
    case 'upscaling': return 'Upscaling video'
    case 'encoding': return 'Encoding video'
    case 'finalizing': return 'Finalizing export'
    case 'complete': return 'Complete'
    default: {
      if (message.includes('masking')) return 'Masking faces'
      if (message.includes('encoding')) return 'Encoding video'
      if (message.includes('finalizing')) return 'Finalizing export'
      return 'Preparing'
    }
  }
}

export function ExportProgress({ exporting, job, title, onCancel }: {
  exporting: boolean
  job: JobProgress | null
  title?: string
  onCancel?: () => void
}): React.JSX.Element | null {
  const [cancellingId, setCancellingId] = useState<string | null>(null)
  if (!exporting) return null
  const activeJob = activeExportJob(job)
  const cancelling = activeJob !== null && cancellingId === activeJob.id
  return (
    <div className="modal-backdrop export-backdrop">
      <div className="hud-dialog export-dialog" role="dialog" aria-modal="true" aria-labelledby="export-progress-title">
        <h2 id="export-progress-title">{title ?? 'Exporting video'}</h2>
        <div className="export-progress-track">
          {activeJob
            ? <progress aria-label="Export progress" max="1" value={activeJob.progress} />
            : <progress aria-label="Preparing export" />}
          <span className="export-scanner" aria-hidden="true">
            <span className="export-scanner-sweep" />
          </span>
        </div>
        <p>{cancelling ? 'Cancelling… waiting for processing to stop safely.' : progressMessage(activeJob)}</p>
        <div className="export-status" aria-live="polite">
          <span data-testid="export-phase">Phase: {cancelling ? 'Stopping' : progressPhase(activeJob)}</span>
          <span data-testid="export-eta">{cancelling ? 'Releasing processing resources…' : `Stage ETA: ${formatEta(activeJob?.etaSeconds)}`}</span>
        </div>
        <div className="dialog-actions">
          <button autoFocus disabled={!activeJob || cancelling} onClick={() => {
            if (!activeJob) return
            setCancellingId(activeJob.id)
            if (onCancel) onCancel()
            else {
              // false: nothing held the id (the job just ended or never ran), so Cancel stays usable.
              const retry = (): void => { setCancellingId((id) => id === activeJob.id ? null : id) }
              void window.otc.cancelJob(activeJob.id).then((accepted) => { if (!accepted) retry() }, retry)
            }
          }}>{cancelling ? 'Cancelling…' : 'Cancel'}</button>
        </div>
      </div>
    </div>
  )
}
