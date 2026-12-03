// Which /listening/<year> pages get prerendered. Derived from a constant, not the API, so a
// Worker outage can't fail the build — the range extends itself each January.

/** First year with scrobbles in the archive. */
export const FIRST_LISTENING_YEAR = 2021

export function listeningYears(now = new Date()): number[] {
  const years: number[] = []
  for (let y = now.getFullYear(); y >= FIRST_LISTENING_YEAR; y--) years.push(y)
  return years
}

/** The day each year's Wrapped goes up on the timeline — the same day /listening starts calling it out. */
export const wrappedDate = (year: number): string => `${year}-12-01`

/**
 * Years whose Wrapped is out as of `today` (a YYYY-MM-DD key; pass the viewer's local day),
 * newest first. Derived, not stored, so every December adds one with nothing to update.
 */
export function wrappedReleaseYears(today: string): number[] {
  const years: number[] = []
  for (let y = Number(today.slice(0, 4)); y >= FIRST_LISTENING_YEAR; y--) {
    if (wrappedDate(y) <= today) years.push(y)
  }
  return years
}
