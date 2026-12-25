import { execFile } from 'node:child_process'
import { rm } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import type { ExportRequest, ProjectCanvas } from '../types'
import { ffmpegPath, hardwareFfmpegCandidates } from './binaries'
import { exportBitrateTarget, muxVideoAudioArgs, youtubeH264BitrateBps } from './export-bitrate'
import { hardwareLabelForRenderNode, SDR_BT709_COLOR_TAGS, SDR_RGB_TO_NV12_FILTER, vaapiCodecOutput, vaapiCodecs, vaapiProbeArgs } from './export-encoder'
import { runFacePipeline, type FaceCommand } from './face-process'
import { jobs } from './jobs'
import { prepareFfmpegArguments } from './ffmpeg-arguments'

const execFileAsync = promisify(execFile)

interface ExportFilter {
  graph: string
  videoLabel: string
  audioLabel: string
}

const pkexecPath = '/usr/bin/pkexec'
const bashPath = '/bin/bash'
const combinedPipelineScript = 'count=$1; shift; detector=("${@:1:count}"); shift "$count"; "${detector[@]}" | "$@"'
const spanObuScript = [
  'cancel_file=$1; shift',
  '[[ -e "$cancel_file" ]] && exit 130',
  'probe_count=$1; shift',
  'probe=("${@:1:probe_count}"); shift "$probe_count"',
  'wait_span() {',
  '  local pid=$1 mode=$2',
  '  local waited=0',
  '  while kill -0 "$pid" 2>/dev/null; do',
  '    if [[ -e "$cancel_file" ]]; then',
  '      if [[ "$mode" == "vaapi" ]]; then',
  '        kill -TERM "$pid" 2>/dev/null || true',
  '      else',
  '        waited=$((waited + 1))',
  '        if (( waited >= 100 )); then pkill -TERM -P "$pid" 2>/dev/null || true; kill -TERM "$pid" 2>/dev/null || true; fi',
  '      fi',
  '    fi',
  '    sleep 0.05',
  '  done',
  '  wait "$pid"',
  '  local rc=$?',
  '  [[ -e "$cancel_file" ]] && return 130',
  '  return $rc',
  '}',
  '"${probe[@]}" </dev/null >/dev/null 2>/dev/null &',
  'wait_span $! vaapi || { rc=$?; [[ $rc -eq 130 ]] && exit 130; exit 1; }',
  '[[ -e "$cancel_file" ]] && exit 130',
  'echo "otc-upscale: starting" >&2',
  'span_count=$1; shift',
  'for ((i=0; i<span_count; i++)); do',
  '  [[ -e "$cancel_file" ]] && exit 130',
  '  kind=$1; shift',
  '  if [[ "$kind" == "vaapi" ]]; then',
  '    c1=$1; shift; cmd1=("${@:1:c1}"); shift "$c1"',
  '    "${cmd1[@]}" &',
  '    wait_span $! vaapi || exit $?',
  '  else',
  '    c1=$1; shift; cmd1=("${@:1:c1}"); shift "$c1"',
  '    c2=$1; shift; cmd2=("${@:1:c2}"); shift "$c2"',
  '    c3=$1; shift; cmd3=("${@:1:c3}"); shift "$c3"',
  '    ( "${cmd1[@]}" | "${cmd2[@]}" | "${cmd3[@]}" ) &',
  '    wait_span $! ai || exit $?',
  '  fi',
  'done'
].join('\n')

const MAX_PRIVILEGED_SPAN_ARGS = 2048
const MAX_PRIVILEGED_SPAN_BYTES = 256 * 1024
const encoderProbeScript = [
  'candidate_count=$1',
  'shift',
  'for ((candidate=0; candidate<candidate_count; candidate++)); do',
  '  probe_count=$1',
  '  shift',
  '  probe=("${@:1:probe_count}")',
  '  shift "$probe_count"',
  '  stream_count=$1',
  '  shift',
  '  stream=("${@:1:stream_count}")',
  '  shift "$stream_count"',
  '  if "${probe[@]}" </dev/null >/dev/null 2>/dev/null; then',
  '    exec "${stream[@]}"',
  '  fi',
  'done',
  'exit 1'
].join('\n')

function hasVaapiEncoder(output: string): boolean {
  const pattern = new RegExp(`^\\s*V\\S*\\s+(?:${vaapiCodecs.join('|')})(?:\\s|$)`)
  return output.split(/\r?\n/).some((line) => pattern.test(line))
}

export async function vaapiFfmpegPath(): Promise<string> {
  for (const executable of hardwareFfmpegCandidates()) {
    try {
      const result = await execFileAsync(executable, ['-hide_banner', '-encoders'], { encoding: 'utf8', timeout: 10_000, maxBuffer: 4 * 1024 * 1024 })
      if (hasVaapiEncoder(result.stdout)) return executable
    } catch {
      // Try the next trusted FFmpeg candidate.
    }
  }
  throw new Error('No FFmpeg executable with VAAPI video encoding support is available')
}

/**
 * Privileged encoding writes only to stdout. The following unprivileged
 * process owns every output file written to disk.
 */
export function privilegedVideoEncoderCommand(
  canvas: Pick<ProjectCanvas, 'width' | 'height' | 'fps'>,
  duration: number,
  renderNode: string,
  hardwareExecutable: string,
  pixelFormat: 'rgb24' | 'nv12' = 'rgb24',
  frames?: number,
  h264TargetBps?: number
): FaceCommand {
  const targetBps = h264TargetBps ?? youtubeH264BitrateBps(canvas)
  // Face and AI workers emit RGB24; ordinary export opts into NV12 below.
  const uploadFilter = pixelFormat === 'rgb24' ? SDR_RGB_TO_NV12_FILTER : 'format=nv12,hwupload'
  const colorTags = pixelFormat === 'rgb24' ? SDR_BT709_COLOR_TAGS : []
  const candidateArgs = vaapiCodecs.flatMap((codec) => {
    const probe = [hardwareExecutable, ...vaapiProbeArgs(renderNode, codec)]
    const stream = [
      hardwareExecutable, '-hide_banner', '-loglevel', 'error', '-filter_threads', '4', '-threads', '4',
      '-vaapi_device', renderNode,
      '-f', 'rawvideo', '-pixel_format', pixelFormat, '-video_size', `${canvas.width}x${canvas.height}`, '-framerate', String(canvas.fps),
      '-i', 'pipe:0', '-an', '-vf', uploadFilter, ...vaapiCodecOutput(codec, targetBps), ...colorTags,
      ...(frames === undefined ? ['-t', String(duration)] : ['-frames:v', String(frames)]), '-f', 'nut', 'pipe:1'
    ]
    return [String(probe.length), ...probe, String(stream.length), ...stream]
  })
  return {
    executable: pkexecPath,
    args: ['--disable-internal-agent', bashPath, '-o', 'pipefail', '-c', encoderProbeScript, '--', String(vaapiCodecs.length), ...candidateArgs],
    elevated: true
  }
}

function unwrappedPrivilegedCommand(command: FaceCommand): { executable: string; args: string[] } {
  if (command.executable !== pkexecPath || command.args[0] !== '--disable-internal-agent') {
    return { executable: command.executable, args: command.args }
  }
  const executable = command.args[1]
  if (!executable) throw new Error('Privileged pipeline command has no inner executable')
  return { executable, args: command.args.slice(2) }
}

/** Combines detector and encoder under one authorization prompt without shell interpolation. */
export function privilegedFacePipelineCommand(detector: FaceCommand, encoder: FaceCommand): FaceCommand {
  const innerDetector = unwrappedPrivilegedCommand(detector)
  const innerEncoder = unwrappedPrivilegedCommand(encoder)
  const detectorArgs = [innerDetector.executable, ...innerDetector.args]
  const encoderArgs = [innerEncoder.executable, ...innerEncoder.args]
  return {
    executable: pkexecPath,
    args: [
      '--disable-internal-agent', bashPath, '-o', 'pipefail', '-c', combinedPipelineScript, '--',
      String(detectorArgs.length), ...detectorArgs, ...encoderArgs
    ],
    elevated: true
  }
}

/** The remux writer deliberately runs as the calling user, never under pkexec. */
export function nutVideoRemuxCommand(output: string, executable = ffmpegPath()): FaceCommand {
  return { executable, args: [
    '-hide_banner', '-y', '-f', 'nut', '-i', 'pipe:0', '-c:v', 'copy', '-an',
    '-progress', 'pipe:1', '-nostats', output
  ] }
}

/** Remux a continuous raw AV1 OBU stream from stdout as the calling user. */
export function obuVideoRemuxCommand(fps: number, output: string, executable = ffmpegPath()): FaceCommand {
  return { executable, args: [
    '-hide_banner', '-y', '-fflags', '+genpts', '-r', String(fps), '-f', 'obu', '-i', 'pipe:0',
    '-c:v', 'copy', '-an', '-progress', 'pipe:1', '-nostats', output
  ] }
}

export type PrivilegedSpanEntry =
  | { kind: 'vaapi'; command: string[] }
  | { kind: 'ai'; decoder: string[]; worker: string[]; encoder: string[] }

/** Runs mixed VAAPI and AI spans under one pkexec prompt, streaming raw AV1 OBUs to stdout. */
export function privilegedSpanObuCommand(
  renderNode: string,
  hardwareExecutable: string,
  spans: readonly PrivilegedSpanEntry[],
  cancelFile = ''
): FaceCommand {
  const probe = [hardwareExecutable, ...vaapiProbeArgs(renderNode, 'av1_vaapi')]
  const payload: string[] = [cancelFile, String(probe.length), ...probe, String(spans.length)]
  for (const span of spans) {
    if (span.kind === 'vaapi') {
      payload.push('vaapi', String(span.command.length), ...span.command)
    } else {
      payload.push(
        'ai',
        String(span.decoder.length), ...span.decoder,
        String(span.worker.length), ...span.worker,
        String(span.encoder.length), ...span.encoder
      )
    }
  }
  const bytes = payload.reduce((sum, item) => sum + Buffer.byteLength(item, 'utf8') + 1, 0)
  if (payload.length > MAX_PRIVILEGED_SPAN_ARGS || bytes > MAX_PRIVILEGED_SPAN_BYTES) {
    throw new Error('Privileged span command exceeds inline argument limits')
  }
  return {
    executable: pkexecPath,
    args: ['--disable-internal-agent', bashPath, '-o', 'pipefail', '-c', spanObuScript, '--', ...payload],
    elevated: true,
    workerStatus: true
  }
}

function privilegedPipelineCommands(
  request: ExportRequest,
  inputArgs: string[],
  filter: ExportFilter,
  directory: string,
  duration: number,
  renderNode: string,
  hardwareExecutable: string
): [FaceCommand, FaceCommand, FaceCommand] {
  const { width, height, fps } = request.canvas
  const bitrateTarget = exportBitrateTarget(request)
  const normalExecutable = ffmpegPath()
  const audio = join(directory, 'gpu-audio.m4a')
  const video = join(directory, 'gpu-video.mp4')
  return [
    { executable: normalExecutable, args: [
      ...inputArgs, '-y', '-filter_complex_threads', '4', '-filter_complex', filter.graph,
      '-map', `[${filter.videoLabel}]`, '-t', String(duration), '-an', '-pix_fmt', 'nv12', '-threads', '2', '-f', 'rawvideo', 'pipe:1',
      '-map', `[${filter.audioLabel}]`, '-t', String(duration), '-vn', '-c:a', 'aac', '-b:a', '256k', audio
    ] },
    privilegedVideoEncoderCommand({ width, height, fps }, duration, renderNode, hardwareExecutable, 'nv12', undefined, bitrateTarget),
    nutVideoRemuxCommand(video, normalExecutable)
  ]
}

/**
 * The graph goes to the selected stream on stdin, not in argv: dense captions make it larger than one argv string may
 * be. It must not become a -filter_complex_script file either: root would then read instructions from a file in the
 * user's job directory, which any process of the user could rewrite between the prompt and the read (a graph can read
 * root-only files into the video). The pipe is open only to this process. The probes read /dev/null, so the stream that
 * runs gets every byte.
 */
export function privilegedHybridVaapiCommand(
  canvas: Pick<ProjectCanvas, 'fps'>,
  inputArgs: string[],
  filter: Pick<ExportFilter, 'graph' | 'videoLabel'>,
  duration: number,
  renderNode: string,
  hardwareExecutable: string,
  bitrateTarget: number
): FaceCommand {
  const candidateArgs = vaapiCodecs.flatMap((codec) => {
    const probe = [hardwareExecutable, ...vaapiProbeArgs(renderNode, codec)]
    const stream = [
      hardwareExecutable, '-hide_banner', '-loglevel', 'error', '-filter_threads', '4', '-threads', '4',
      '-init_hw_device', `vaapi=enc:${renderNode}`, '-filter_hw_device', 'enc',
      ...inputArgs, '-nostdin', '-filter_complex_threads', '4', '-filter_complex_script', 'pipe:0',
      '-map', `[${filter.videoLabel}]`, '-an', '-r:v', String(canvas.fps), '-fps_mode:v', 'cfr',
      ...vaapiCodecOutput(codec, bitrateTarget), '-t', String(duration), '-f', 'nut', 'pipe:1'
    ]
    return [String(probe.length), ...probe, String(stream.length), ...stream]
  })
  return {
    executable: pkexecPath,
    args: ['--disable-internal-agent', bashPath, '-o', 'pipefail', '-c', encoderProbeScript, '--', String(vaapiCodecs.length), ...candidateArgs],
    elevated: true,
    input: filter.graph
  }
}

export async function encodeWithPrivilegedHybridGpu(
  request: ExportRequest,
  hybridInputArgs: string[],
  hybridFilter: Pick<ExportFilter, 'graph' | 'videoLabel'>,
  audioInputArgs: string[],
  audioFilter: Pick<ExportFilter, 'graph' | 'audioLabel'>,
  directory: string,
  output: string,
  duration: number,
  jobId: string,
  renderNode: string
): Promise<void> {
  const executable = await vaapiFfmpegPath()
  const audio = join(directory, 'gpu-audio.m4a')
  const video = join(directory, 'gpu-video.mp4')
  const hardwareLabel = await hardwareLabelForRenderNode(renderNode)
  const commands: [FaceCommand, FaceCommand] = [
    privilegedHybridVaapiCommand(
      request.canvas, hybridInputArgs, hybridFilter, duration, renderNode, executable, exportBitrateTarget(request)
    ),
    nutVideoRemuxCommand(video, ffmpegPath())
  ]
  try {
    await runFacePipeline(
      commands,
      jobId,
      duration,
      {
        label: hardwareLabel ? `Encoding video using ${hardwareLabel}` : 'Encoding video', phase: 'encoding',
        authorizationMessage: 'GPU video encoding authorization was denied, cancelled, or unavailable',
        ...(hardwareLabel === undefined ? {} : { hardwareLabel })
      }
    )
    const audioArgs = await prepareFfmpegArguments([
      ...audioInputArgs, '-y', '-filter_complex_threads', '4', '-filter_complex', audioFilter.graph,
      '-map', `[${audioFilter.audioLabel}]`, '-t', String(duration), '-vn', '-c:a', 'aac', '-b:a', '256k',
      '-progress', 'pipe:1', '-nostats', audio
    ], directory)
    await jobs.run(ffmpegPath(), audioArgs, 'export', duration, jobId, '', { phase: 'finalizing', announce: false, suppressTerminal: true })
    await jobs.run(
      ffmpegPath(), muxVideoAudioArgs(video, audio, output),
      'export', duration, jobId, '', { phase: 'finalizing', announce: false }
    )
  } catch (error) {
    await Promise.all([
      rm(video, { force: true }).catch(() => undefined),
      rm(audio, { force: true }).catch(() => undefined),
      rm(output, { force: true }).catch(() => undefined)
    ])
    throw error
  }
}

export async function encodeWithPrivilegedGpu(
  request: ExportRequest,
  inputArgs: string[],
  filter: ExportFilter,
  directory: string,
  output: string,
  duration: number,
  jobId: string,
  renderNode: string
): Promise<void> {
  const executable = await vaapiFfmpegPath()
  const audio = join(directory, 'gpu-audio.m4a')
  const video = join(directory, 'gpu-video.mp4')
  const hardwareLabel = await hardwareLabelForRenderNode(renderNode)
  const commands = privilegedPipelineCommands(request, inputArgs, filter, directory, duration, renderNode, executable)
  commands[0].args = await prepareFfmpegArguments(commands[0].args, directory)
  await runFacePipeline(
    commands,
    jobId,
    duration,
    {
      label: hardwareLabel ? `Encoding video using ${hardwareLabel}` : 'Encoding video', phase: 'encoding',
      authorizationMessage: 'GPU video encoding authorization was denied, cancelled, or unavailable',
      ...(hardwareLabel === undefined ? {} : { hardwareLabel })
    }
  )
  await jobs.run(
    ffmpegPath(), muxVideoAudioArgs(video, audio, output),
    'export', duration, jobId, '', { phase: 'finalizing', announce: false }
  )
}
