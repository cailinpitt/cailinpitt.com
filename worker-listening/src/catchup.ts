// Ingest reads Last.fm's newest page (50) each minute. That's plenty in steady state, but a
// scrobbler that delivers late (Spotify's Last.fm link can hold plays back for hours, then
// hand them over at once) can land more than a page between two ticks — and everything below
// the newest 50 used to be skipped for good, since the next tick starts from the newest play.
// When a page is entirely new, there may be a gap under it: ingest walks it oldest-first, a
// page per tick, holding its cursor at what's actually stored rather than at the newest play.

import type { Scrobble } from './lastfm'

/** Re-offer an hour of overlap on a normal pull: Last.fm can deliver a scrobble late or out of order. */
export const INGEST_GRACE = 3600

export interface IngestCursor {
  /** Newest play Last.fm reported last tick. */
  lastPlayed: number | null
  /** Newest play known stored with nothing missing beneath it; behind lastPlayed mid catch-up. */
  ingestedThrough?: number
}

/** Unix-second bounds (inclusive) of the stretch the newest page didn't reach. */
export interface GapRange {
  from: number
  to: number
}

/**
 * Where the newest page leaves a possible gap, or null when it overlaps what's stored.
 * Mid catch-up the range starts just past the cursor, not an hour back, so every tick's
 * oldest page is strictly newer than the last and the walk can't stall.
 */
export function gapBelow(page: Scrobble[], cursor: IngestCursor): GapRange | null {
  const through = cursor.ingestedThrough ?? cursor.lastPlayed
  if (!through || !page.length) return null
  const catchingUp = cursor.lastPlayed != null && through < cursor.lastPlayed
  const from = catchingUp ? through + 1 : through - INGEST_GRACE + 1
  const oldest = page[page.length - 1].uts
  // The page already reaches back past the cursor: no gap.
  if (oldest < from) return null
  return { from, to: oldest - 1 }
}

/** Rows from a page that are new relative to the cursor (the overlap is re-offered; INSERT OR IGNORE drops it). */
export function freshRows(page: Scrobble[], cursor: IngestCursor): Scrobble[] {
  const through = cursor.ingestedThrough ?? cursor.lastPlayed
  if (!through) return page
  return page.filter((s) => s.uts > through - INGEST_GRACE)
}
