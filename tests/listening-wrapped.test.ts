import { describe, expect, it } from 'vitest'
import { buildCards, deriveTraits, formatGap, formatHour, formatSpan, MIN_SCROBBLES } from '../src/lib/wrapped'
import type { PeriodStats } from '../src/lib/listening'

// The narrative editorializes, so the risk is stating something the data doesn't support. These pin the restraint.

/** A blob with everything present; tests override just the field under test. */
function stats(over: Partial<PeriodStats> = {}): PeriodStats {
  return {
    kind: 'y',
    key: '2026',
    label: '2026',
    start: 0,
    end: 0,
    complete: true,
    computedAt: 0,
    scrobbles: 10_000,
    artists: 500,
    albums: 800,
    tracks: 3_000,
    perDay: 30,
    activeDays: 300,
    silentDays: 65,
    top: {
      artists: [{ name: 'Alpha', count: 900, share: 9, image: null, prevRank: null }],
      albums: [{ album: 'Record', artist: 'Alpha', count: 300, share: 3, image: null, prevRank: null }],
      tracks: [{ track: 'Song', artist: 'Alpha', count: 120, share: 1.2, image: null, prevRank: null }],
    },
    clock: new Array(24).fill(10),
    weekdays: new Array(7).fill(10),
    grid: new Array(168).fill(1),
    peakHour: 17,
    quietestHour: 4,
    peakWeekday: 1,
    weekendShare: 28,
    lateNightShare: 2,
    series: [],
    busiestDay: { date: '2026-03-04', count: 155 },
    busiestHour: { hour: 17, count: 900 },
    streaks: { longest: 9, longestSilence: 3 },
    sessions: { count: 900, avgTracks: 11, longest: { start: 0, end: 0, tracks: 44, topArtist: 'Alpha' } },
    binges: [],
    albumListens: [],
    loyalty: { repeatRate: 2.1, top10Share: 35, effectiveArtists: 90, obsession: null },
    curios: { remix: 0, live: 0, acoustic: 0, collab: 0, longestTitle: null },
    genres: [{ name: 'indie rock', count: 2000, share: 30 }],
    newGenres: [],
    genreDiversity: 6,
    genreSeries: [],
    genreCoverage: 90,
    origins: {
      countries: [
        { code: 'US', count: 5000, share: 60 },
        { code: 'GB', count: 2000, share: 24 },
      ],
      decades: [],
      groupShare: 70,
      soloShare: 30,
      coverage: 85,
    },
    listening: { seconds: 2_721_600, coverage: 80, avgTrackSeconds: 210, topByTime: [], longest: null },
    moving: { plays: 0, share: 0, activities: 0, byKind: [], topArtists: [], topTracks: [] },
    milestones: [],
    first: null,
    last: null,
    discovery: { artists: 200, albums: 300, tracks: 900, rate: 30, newArtists: [], returning: [] },
    abandoned: [],
    delta: { scrobbles: null, artists: null, tracks: null, perDay: null },
    ...over,
  }
}

describe('formatting', () => {
  it('names hours the way people say them', () => {
    expect(formatHour(0)).toBe('midnight')
    expect(formatHour(12)).toBe('noon')
    expect(formatHour(9)).toBe('9am')
    expect(formatHour(17)).toBe('5pm')
  })

  it('scales the span to something readable', () => {
    expect(formatSpan(1800)).toBe('30 minutes')
    expect(formatSpan(7200)).toBe('2 hours')
    expect(formatSpan(2_721_600)).toBe('756 hours')
  })
})

describe('the thin-data floor', () => {
  it('produces nothing at all below the minimum', () => {
    const thin = stats({ scrobbles: MIN_SCROBBLES - 1 })
    expect(buildCards(thin)).toEqual([])
    expect(deriveTraits(thin)).toEqual([])
  })
})

describe('cards', () => {
  it('leads with the totals and includes the leaderboards', () => {
    const cards = buildCards(stats())
    expect(cards[0].kicker).toBe('I played')
    expect(cards[0].value).toBe('10,000 tracks')
    expect(cards.some((c) => c.value === 'Alpha')).toBe(true)
    expect(cards.some((c) => c.value === 'Song')).toBe(true)
  })

  it('leads the time card with minutes', () => {
    const card = buildCards(stats()).find((c) => c.kicker === 'That is')
    expect(card?.value).toBe('45,360 minutes')
    expect(card?.detail).toBe('756 hours, or 31.5 days of music end to end.')
  })

  it('omits listening time when durations are unknown', () => {
    const cards = buildCards(
      stats({ listening: { seconds: 0, coverage: 0, avgTrackSeconds: 0, topByTime: [], longest: null } }),
    )
    expect(cards.some((c) => c.kicker === 'That is')).toBe(false)
  })

  it('refuses to name a top genre on thin coverage', () => {
    // 30% classified is not a fact about the year, however confident the share looks.
    const cards = buildCards(stats({ genreCoverage: 30 }))
    expect(cards.some((c) => c.kicker === 'My sound')).toBe(false)

    const good = buildCards(stats({ genreCoverage: 90 }))
    expect(good.some((c) => c.kicker === 'My sound')).toBe(true)
  })

  it('refuses to talk about geography on thin coverage', () => {
    const cards = buildCards(stats({ origins: { ...stats().origins, coverage: 20 } }))
    expect(cards.some((c) => c.kicker === 'From')).toBe(false)
  })

  it('skips a short listening session rather than calling it a sitting', () => {
    const cards = buildCards(
      stats({ sessions: { count: 10, avgTracks: 3, longest: { start: 0, end: 0, tracks: 5, topArtist: null } } }),
    )
    expect(cards.some((c) => c.kicker === 'Longest sitting')).toBe(false)
  })

  it('survives a blob with empty leaderboards', () => {
    const cards = buildCards(stats({ top: { artists: [], albums: [], tracks: [] } }))
    expect(cards.length).toBeGreaterThan(0)
    expect(cards.every((c) => typeof c.value === 'string' && c.value.length > 0)).toBe(true)
  })
})

describe('traits', () => {
  it('calls high discovery with low concentration an explorer', () => {
    const t = deriveTraits(
      stats({
        discovery: { ...stats().discovery, rate: 60 },
        loyalty: { ...stats().loyalty, top10Share: 25 },
      }),
    )
    expect(t.map((x) => x.label)).toContain('Explorer')
  })

  it('calls heavy concentration a loyalist', () => {
    const t = deriveTraits(stats({ loyalty: { ...stats().loyalty, top10Share: 70 } }))
    expect(t.map((x) => x.label)).toContain('Loyalist')
  })

  it('never calls the same period both explorer and loyalist', () => {
    for (const rate of [5, 20, 45, 60, 90]) {
      for (const share of [10, 30, 55, 80]) {
        const t = deriveTraits(
          stats({
            discovery: { ...stats().discovery, rate },
            loyalty: { ...stats().loyalty, top10Share: share },
          }),
        ).map((x) => x.label)
        expect(t.includes('Explorer') && t.includes('Loyalist'), `${rate}/${share}`).toBe(false)
      }
    }
  })

  it('reads the clock', () => {
    expect(deriveTraits(stats({ lateNightShare: 25 })).map((x) => x.label)).toContain('Night owl')
    expect(
      deriveTraits(stats({ lateNightShare: 1, peakHour: 8 })).map((x) => x.label),
    ).toContain('Early riser')
    expect(
      deriveTraits(stats({ lateNightShare: 1, peakHour: 22 })).map((x) => x.label),
    ).toContain('Evening listener')
  })

  it('emits at most one time-of-day trait', () => {
    const timeLabels = new Set(['Night owl', 'Early riser', 'Evening listener'])
    for (const [late, peak] of [[25, 8], [25, 22], [1, 8], [1, 22], [1, 14]] as const) {
      const hits = deriveTraits(stats({ lateNightShare: late, peakHour: peak })).filter((t) =>
        timeLabels.has(t.label),
      )
      expect(hits.length, `${late}/${peak}`).toBeLessThanOrEqual(1)
    }
  })

  it('stays quiet about genre when coverage is thin', () => {
    const t = deriveTraits(
      stats({ genreCoverage: 20, genres: [{ name: 'hardcore', count: 100, share: 80 }] }),
    )
    expect(t.some((x) => x.label.includes('devotee'))).toBe(false)
    expect(t.some((x) => x.label === 'Eclectic')).toBe(false)
  })

  it('names a devotee only on a dominant, well-covered genre', () => {
    const t = deriveTraits(
      stats({
        genreCoverage: 95,
        genreDiversity: 3,
        genres: [{ name: 'hardcore', count: 5000, share: 55 }],
      }),
    )
    expect(t.map((x) => x.label)).toContain('Hardcore devotee')
  })

  it('speaks in the first person, never addressing the reader', () => {
    // This is Cailin's data on Cailin's site; "you played" would imply otherwise.
    const all = [
      ...deriveTraits(stats({ lateNightShare: 25, weekendShare: 45 })).flatMap((t) => [t.label, t.detail]),
      ...buildCards(stats()).flatMap((c) => [c.kicker, c.value, c.detail ?? '']),
    ]
    for (const text of all) {
      expect(text, text).not.toMatch(/\byou(r|rs)?\b/i)
    }
  })

  it('always cites a number in its evidence', () => {
    for (const trait of deriveTraits(stats({ lateNightShare: 25, streaks: { longest: 30, longestSilence: 1 } }))) {
      expect(trait.detail, trait.label).toMatch(/\d/)
    }
  })
})

describe('year-in-review cards', () => {
  const card = (cards: ReturnType<typeof buildCards>, kicker: string) => cards.find((c) => c.kicker === kicker)

  it('compares per day, so a partial year is not penalised for missing weeks', () => {
    // Same plays a day as the previous year, fewer days so far.
    const now = stats({ scrobbles: 9_000, activeDays: 290, silentDays: 10 })
    const previous = stats({ key: '2025', scrobbles: 10_950, activeDays: 360, silentDays: 5 })
    const c = card(buildCards(now, { previous }), 'Versus 2025')
    expect(c?.value).toBe('Plays a day level')
    expect(c?.detail).toContain('Alpha on top both years')
  })

  it('skips year-over-year without a previous year', () => {
    expect(card(buildCards(stats()), 'Versus 2025')).toBeUndefined()
  })

  it('lists runners-up under the top artist', () => {
    const s = stats({
      top: {
        ...stats().top,
        artists: ['A', 'B', 'C', 'D', 'E', 'F'].map((name, i) => ({ name, count: 100 - i, share: 1, image: null, prevRank: null })),
      },
    })
    expect(card(buildCards(s), 'Most played artist')?.list?.map((l) => l.label)).toEqual(['B', 'C', 'D', 'E'])
  })

  it('names an artist ranked well above their play count by hours', () => {
    const s = stats({
      top: { ...stats().top, artists: ['A', 'B', 'C', 'D'].map((name) => ({ name, count: 1, share: 1, image: null, prevRank: null })) },
      listening: {
        ...stats().listening,
        topByTime: [{ name: 'A', seconds: 9000 }, { name: 'D', seconds: 8000 }],
      },
    })
    const c = card(buildCards(s), 'Most hours, not most plays')
    expect(c?.value).toBe('D')
    expect(c?.detail).toContain('only #4 by plays')
  })

  it('stays quiet when hours and plays agree', () => {
    const s = stats({ listening: { ...stats().listening, topByTime: [{ name: 'Alpha', seconds: 9000 }] } })
    expect(card(buildCards(s), 'Most hours, not most plays')).toBeUndefined()
  })

  it('builds month by month only from enough months', () => {
    const month = (key: string, name: string) =>
      stats({ kind: 'm', key, scrobbles: 500, top: { ...stats().top, artists: [{ name, count: 50, share: 10, image: null, prevRank: null }] } })
    const two = [month('2026-01', 'A'), month('2026-02', 'B')]
    expect(card(buildCards(stats(), { months: two }), 'Month by month')).toBeUndefined()
    const c = card(buildCards(stats(), { months: [month('2026-03', 'A'), ...two] }), 'Month by month')
    expect(c?.list?.map((l) => l.note)).toEqual(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'])
    expect(c?.list?.slice(0, 4).map((l) => l.label)).toEqual(['A', 'B', 'A', '—'])
    expect(c?.value).toBe('2 obsessions')
  })

  it('marks only the month still in progress as so far', () => {
    const month = (key: string, complete: boolean) =>
      stats({ kind: 'm', key, complete, scrobbles: 500, top: { ...stats().top, artists: [{ name: key, count: 50, share: 10, image: null, prevRank: null }] } })
    const c = card(
      buildCards(stats(), { months: [month('2026-10', true), month('2026-11', true), month('2026-12', false)] }),
      'Month by month',
    )
    expect(c?.list?.slice(9).map((l) => l.sub)).toEqual([undefined, undefined, 'so far'])
  })

  it('welcomes back the longest-gone artist', () => {
    const s = stats({ discovery: { ...stats().discovery, returning: [{ name: 'Gone', gapDays: 2041 }] } })
    expect(card(buildCards(s), 'Welcome back')).toMatchObject({ value: 'Gone', detail: 'back after 5 years away.' })
  })

  it('reads the era as when artists started, and only on coverage', () => {
    const decades = [
      { decade: 2000, count: 10, share: 20 },
      { decade: 2010, count: 40, share: 43.4 },
    ]
    const s = stats({ origins: { ...stats().origins, decades } })
    expect(card(buildCards(s), 'My era')?.value).toBe('The 2010s')
    const thin = stats({ origins: { ...stats().origins, decades, coverage: 30 } })
    expect(card(buildCards(thin), 'My era')).toBeUndefined()
  })

  it('picks the roundest milestone', () => {
    const s = stats({
      milestones: [
        { n: 95_000, uts: 1_777_050_089, track: 'X', artist: 'Y' },
        { n: 100_000, uts: 1_784_051_803, track: 'JCult', artist: 'A Beacon School' },
        { n: 105_000, uts: 1_791_317_778, track: 'Z', artist: 'Y' },
      ],
    })
    expect(card(buildCards(s), 'Milestone')?.value).toBe('Scrobble #100,000')
  })

  it('counts top-ten artists seen live that year, case-insensitively', () => {
    const concerts = [
      { date: '2026-10-16', artists: ['alpha', 'Opener'] },
      { date: '2025-05-01', artists: ['Alpha'] },
    ]
    expect(card(buildCards(stats(), { concerts }), 'Seen live')).toMatchObject({
      value: '1 of my top 10',
      detail: 'across 1 show: Alpha.',
    })
  })

  it('bookends the year, calling the last play "latest" while it runs', () => {
    const play = { uts: 1_767_291_071, track: 'Tunnel', artist: 'Crumb', album: 'Ice Melt', image: null, mbid: null }
    const cards = buildCards(stats({ complete: false, first: play, last: play }))
    expect(card(cards, 'First play of the year')?.detail).toBe('Crumb · January 1.')
    expect(cards.at(-1)?.kicker).toBe('Latest play')
  })

  it('says gaps in plain words', () => {
    expect(formatGap(2041)).toBe('5 years')
    expect(formatGap(400)).toBe('over a year')
    expect(formatGap(200)).toBe('7 months')
  })
})
