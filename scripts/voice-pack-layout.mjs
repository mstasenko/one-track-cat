import { execFileSync } from 'node:child_process'

/**
 * Ask the build interpreter for its layout, so the pack copies what that interpreter really uses.
 * The OpenVINO version comes from the same query: the requirements pin moves, a literal here did not.
 */
export function voicePackLayout(python) {
  return JSON.parse(execFileSync(python, ['-I', '-c', [
    'import importlib.metadata,json,sys,sysconfig',
    'print(json.dumps(dict(stdlib=sysconfig.get_path("stdlib"), version=f"{sys.version_info.major}.{sys.version_info.minor}",',
    '  libdir=sysconfig.get_config_var("LIBDIR"), library=sysconfig.get_config_var("INSTSONAME") or sysconfig.get_config_var("LDLIBRARY"),',
    '  openvino=importlib.metadata.version("openvino"))))'
  ].join('\n')], { encoding: 'utf8' }))
}

export function voicePackManifest(layout) {
  return JSON.stringify({ format: 1, python: layout.version, openvino: layout.openvino, models: 'download-on-first-use' }, null, 2) + '\n'
}
