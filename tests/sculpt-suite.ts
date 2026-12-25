/**
 * Options of the unit suites that sculpt whole cats or items, analyze portraits or build coat atlases. That work is
 * CPU-bound: on a host shared with other builds a vitest worker gets a fraction of a core, and these suites ran 3 to 9
 * times slower than alone (load 20 to 35), past vitest's 5 s default. Their limit only catches hangs.
 */
export const sculptSuite = { timeout: 60_000 }
