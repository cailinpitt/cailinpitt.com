// Last.fm doesn't only deliver plays as they happen. Two kinds of late arrival lost scrobbles:
//
// - A delayed batch bigger than one page (Spotify's Last.fm link can hold plays back for
//   hours, then hand them over at once). Ingest reads the newest 50, so everything beneath
//   used to be skipped. Now, when a page is entirely new, ingest walks the gap under it
//   oldest-first and holds its cursor at what's actually stored.
// - Stragglers stamped well in the past (Spotify re-scrobbles an earlier track hours later).
//   They land below the hour of overlap ingest re-reads, so reconcile() compares Last.fm's
//   count for the last week against the archive's every few minutes and fills the difference.
//
// Both store at most STORE_CAP rows per tick: every stored row fans out into summary upserts
// (artist, album, track, day), and the free plan allows ~50 D1 statements per invocation.

import type { Scrobble } from './lastfm'

/** Re-offer an hour of overlap on a normal pull: Last.fm can deliver a scrobble late or out of order. */
export const INGEST_GRACE = 3600

/** Most rows stored per tick — 1 insert + ≤4 summary upserts each stays well inside D1's 50. */
export const STORE_CAP = 8

/** How far back reconcile() compares against Last.fm. */
export const RECONCILE_WINDOW = 7 * 86_400

export interface IngestCursor {
  /** Newest play Last.fm reported last tick. */
  lastPlayed: number | null
  /** Newest play known stored with nothing missing beneath it; behind lastPlayed mid catch-up. */
  ingestedThrough?: number
}

/** Unix-second bounds (inclusive) of a stretch to read from Last.fm. */
export interface GapRange {
  from: number
  to: number
}

// Case-folded: Last.fm sometimes re-cases a name after the fact ("twen" → "Twen"), and the
// archive keeps whatever it saw first. Matching exactly would store the play a second time.
export const rowKey = (s: Pick<Scrobble, 'uts' | 'track' | 'artist'>): string =>
  `${s.uts}\u001f${s.track.toLowerCase()}\u001f${s.artist.toLowerCase()}`

const through = (cursor: IngestCursor) => cursor.ingestedThrough ?? cursor.lastPlayed

export const catchingUp = (cursor: IngestCursor): boolean =>
  cursor.ingestedThrough != null && cursor.lastPlayed != null && cursor.ingestedThrough < cursor.lastPlayed

/**
 * Where the newest page leaves a possible gap, or null when it overlaps what's stored.
 * Mid catch-up the range starts just past the cursor, not an hour back, so every tick's
 * oldest page is strictly newer than the last and the walk can't stall.
 */
export function gapBelow(page: Scrobble[], cursor: IngestCursor): GapRange | null {
  const t = through(cursor)
  if (!t || !page.length) return null
  const from = catchingUp(cursor) ? t + 1 : t - INGEST_GRACE + 1
  const oldest = page[page.length - 1].uts
  // The page already reaches back past the cursor: no gap.
  if (oldest < from) return null
  return { from, to: oldest - 1 }
}

/** Rows from a page worth checking against the archive: the new ones plus an hour of overlap. */
export function freshRows(page: Scrobble[], cursor: IngestCursor): Scrobble[] {
  const t = through(cursor)
  if (!t) return page
  return page.filter((s) => s.uts > t - INGEST_GRACE)
}

/**
 * The candidates the archive doesn't have, oldest first and deduplicated, capped at STORE_CAP.
 * `more` says rows were left for the next tick; everything before `take`'s last row is stored.
 */
export function missingRows(
  candidates: Scrobble[],
  existing: Set<string>,
  cap = STORE_CAP,
): { take: Scrobble[]; more: boolean } {
  const seen = new Set<string>()
  const missing: Scrobble[] = []
  for (const s of [...candidates].sort((a, b) => a.uts - b.uts)) {
    const key = rowKey(s)
    if (existing.has(key) || seen.has(key)) continue
    seen.add(key)
    missing.push(s)
  }
  return { take: missing.slice(0, cap), more: missing.length > cap }
}
