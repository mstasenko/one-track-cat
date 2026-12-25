/** One item of a non-empty list. `random` works like Math.random; the clamp keeps a returned 1 on the last item. */
export function pickRandom<T>(items: readonly T[], random: () => number = Math.random): T {
  const index = Math.min(items.length - 1, Math.max(0, Math.floor(random() * items.length)))
  return items[index] as T
}
