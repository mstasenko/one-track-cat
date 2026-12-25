import { execFileSync } from 'node:child_process'
import { sep } from 'node:path'

// `import openvino` posts a usage event to Google Analytics from a child process (openvino/tools/ovc/__init__.py) unless
// the user once ran OpenVINO's opt-out tool: no consent file counts as consent there. The pack leaves the package out;
// every importer then falls back to openvino.tools.ovc.telemetry_stub. Processing stays on this computer.
const omittedPackage = /^openvino_telemetry(-.+\.dist-info)?$/

/** Copy filter for the build environment's site-packages. */
export function shippedSitePackage(path) {
  return !path.split(sep).some((part) => part === '__pycache__' || omittedPackage.test(part))
}

/**
 * Ship bytecode for the runtime library: the workers run with -B (they may run as root, so nothing is written into the
 * pack), and without it every worker start compiles the libraries' source again (imports 3.7 s instead of 1.1 s).
 * Unchecked hash-based files survive the new file times of an extracted archive; the pack is replaced as a whole, never
 * edited in place. The worker scripts beside runtime/ stay source only, so a development pack keeps editable scripts.
 */
export function compileRuntimeBytecode(python, library) {
  execFileSync(python, ['-I', '-m', 'compileall', '-q', '-j', '0', '--invalidation-mode', 'unchecked-hash', library], { stdio: 'inherit' })
}
