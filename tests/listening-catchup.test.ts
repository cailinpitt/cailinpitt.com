import { describe, expect, it } from 'vitest'
import { freshRows, gapBelow, INGEST_GRACE, missingRows, rowKey } from '../worker-listening/src/catchup'
import type { Scrobble } from '../worker-listening/src/lastfm'

// Newest-first, like Last.fm's page.
const page = (...uts: number[]): Scrobble[] =>
  uts.map((u) => ({ uts: u, track: `t${u}`, artist: 'a', album: null, mbid: null, image: null }))

describe('gapBelow', () => {
  it('sees no gap when the page reaches back past the overlap', () => {
    expect(gapBelow(page(10_000, 9_000, 5_000), { lastPlayed: 9_500 })).toBeNull()
  })

  it('flags the stretch under a page that is all new', () => {
    expect(gapBelow(page(50_000, 40_000), { lastPlayed: 10_000 })).toEqual({
      from: 10_000 - INGEST_GRACE + 1,
      to: 39_999,
    })
  })

  it('starts just past the cursor mid catch-up, so the walk always advances', () => {
    expect(gapBelow(page(50_000, 40_000), { lastPlayed: 50_000, ingestedThrough: 20_000 })).toEqual({
      from: 20_001,
      to: 39_999,
    })
  })

  it('has nothing to say on a first run or an empty page', () => {
    expect(gapBelow(page(5), { lastPlayed: null })).toBeNull()
    expect(gapBelow([], { lastPlayed: 5 })).toBeNull()
  })
})

describe('freshRows', () => {
  it('keeps the overlap hour and drops older rows', () => {
    const rows = freshRows(page(10_000, 7_000, 6_000), { lastPlayed: 10_000 })
    expect(rows.map((r) => r.uts)).toEqual([10_000, 7_000])
  })

  it('measures from the catch-up cursor, not the newest play', () => {
    const rows = freshRows(page(50_000, 21_000, 15_000), { lastPlayed: 50_000, ingestedThrough: 20_000 })
    expect(rows.map((r) => r.uts)).toEqual([50_000, 21_000])
  })
})

describe('missingRows', () => {
  it('drops stored rows and in-batch duplicates, oldest first, capped', () => {
    const rows = page(50, 40, 30, 30, 20, 10)
    const existing = new Set([rowKey(rows[4])])
    expect(missingRows(rows, existing, 2)).toEqual({ take: [rows[5], rows[2]], more: true })
    expect(missingRows(rows, existing).take.map((r) => r.uts)).toEqual([10, 30, 40, 50])
  })

  it('keeps two different songs stamped the same second', () => {
    const a = { uts: 5, track: 'a', artist: 'x', album: null, mbid: null, image: null }
    const b = { ...a, track: 'b' }
    expect(missingRows([a, b], new Set()).take).toHaveLength(2)
  })
})

describe('rowKey', () => {
  it('treats a re-cased name as the same play', () => {
    const a = { uts: 5, track: 'Godlike', artist: 'twen' }
    expect(rowKey(a)).toBe(rowKey({ ...a, artist: 'Twen' }))
  })
})
