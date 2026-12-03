// Turns a period's PeriodStats into a narrative. Pure, no fetching. Two rules: never assert
// what the data doesn't support (missing/thin inputs skip the card or trait), and thresholds
// live in one block (T below) rather than inline. Voice is first person — "I played".

import type { PeriodStats } from './listening'

// Below this many scrobbles, top artist and traits aren't meaningful.
export const MIN_SCROBBLES = 50

const T = {
  /** Share of distinct tracks that were first-ever plays. */
  explorerDiscovery: 45,
  loyalistDiscovery: 20,
  /** Share of plays from the top ten artists. */
  loyalistConcentration: 55,
  explorerConcentration: 30,
  /** Plays per distinct track. */
  repeaterRate: 3.5,
  /** Share of plays between midnight and 5am. */
  nightOwl: 12,
  /** Peak listening hour at or before this reads as a morning habit. */
  earlyPeak: 9,
  /** Peak hour at or after this reads as an evening habit. */
  latePeak: 21,
  /** Share of plays on Saturday and Sunday. Even split is ~28.6%. */
  weekendHeavy: 38,
  weekdayHeavy: 18,
  /** A streak this long is worth remarking on. */
  notableStreak: 14,
  /** Distinct genres before "eclectic" means anything. */
  eclecticGenres: 8,
}

export interface Trait {
  /** Short name, e.g. "Explorer". */
  label: string
  /** The evidence, in plain language. Always cites the number behind it. */
  detail: string
}

// Traits are independent, not one composite archetype — a person can be both a loyalist and
// a night owl. Each is emitted only when its evidence is actually strong.
export function deriveTraits(stats: PeriodStats): Trait[] {
  const out: Trait[] = []
  if (stats.scrobbles < MIN_SCROBBLES) return out

  const discovery = stats.discovery?.rate ?? 0
  const concentration = stats.loyalty?.top10Share ?? 0

  if (discovery >= T.explorerDiscovery && concentration <= T.loyalistConcentration) {
    out.push({
      label: 'Explorer',
      detail: `${discovery}% of the tracks I played were ones I'd never heard before.`,
    })
  } else if (discovery <= T.loyalistDiscovery || concentration >= T.loyalistConcentration) {
    out.push({
      label: 'Loyalist',
      detail: `${concentration}% of my plays came from just ten artists.`,
    })
  }

  if (stats.loyalty?.repeatRate >= T.repeaterRate) {
    out.push({
      label: 'Repeater',
      detail: `I played the average track ${stats.loyalty.repeatRate} times.`,
    })
  }

  if (stats.lateNightShare >= T.nightOwl) {
    out.push({
      label: 'Night owl',
      detail: `${stats.lateNightShare}% of my listening happened after midnight.`,
    })
  } else if (stats.peakHour !== null && stats.peakHour <= T.earlyPeak) {
    out.push({
      label: 'Early riser',
      detail: `My busiest hour was ${formatHour(stats.peakHour)}.`,
    })
  } else if (stats.peakHour !== null && stats.peakHour >= T.latePeak) {
    out.push({
      label: 'Evening listener',
      detail: `My busiest hour was ${formatHour(stats.peakHour)}.`,
    })
  }

  if (stats.weekendShare >= T.weekendHeavy) {
    out.push({
      label: 'Weekend listener',
      detail: `${stats.weekendShare}% of my plays landed on Saturday or Sunday.`,
    })
  } else if (stats.weekendShare > 0 && stats.weekendShare <= T.weekdayHeavy) {
    out.push({
      label: 'Weekday listener',
      detail: `Only ${stats.weekendShare}% of my plays were at the weekend.`,
    })
  }

  // Genre traits only when enough of the period is actually classified.
  if (stats.genreCoverage >= 50 && stats.genres?.length) {
    if (stats.genreDiversity >= T.eclecticGenres) {
      out.push({
        label: 'Eclectic',
        detail: `My listening spread across the equivalent of ${stats.genreDiversity} genres.`,
      })
    } else if (stats.genres[0] && stats.genres[0].share >= 40) {
      out.push({
        label: `${titleCase(stats.genres[0].name)} devotee`,
        detail: `${stats.genres[0].share}% of my classified plays were ${stats.genres[0].name}.`,
      })
    }
  }

  if (stats.albumListens?.length >= 3) {
    out.push({
      label: 'Album listener',
      detail: `I played ${stats.albumListens.length} records front to back.`,
    })
  }

  if (stats.streaks?.longest >= T.notableStreak) {
    out.push({
      label: 'Consistent',
      detail: `I listened every day for ${stats.streaks.longest} days straight.`,
    })
  }

  return out
}

export interface Card {
  /** Small label above the number. */
  kicker: string
  /** The headline value — kept short; it renders very large. */
  value: string
  /** Optional supporting line. */
  detail?: string
  /** Runners-up or a breakdown, listed under the detail. */
  list?: { label: string; sub?: string; note?: string }[]
  /** Takes a full row — for cards whose list needs the room. */
  wide?: boolean
}

/** 17 → "5pm". */
export function formatHour(hour: number): string {
  if (hour === 0) return 'midnight'
  if (hour === 12) return 'noon'
  return hour < 12 ? `${hour}am` : `${hour - 12}pm`
}

const WEEKDAYS = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday']

const titleCase = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)

const num = (n: number) => n.toLocaleString('en-US')

/** Seconds → "756 hours" or "31 days", whichever reads better. */
export function formatSpan(seconds: number): string {
  const hours = seconds / 3600
  if (hours < 1) return `${Math.round(seconds / 60)} minutes`
  if (hours < 72) return `${Math.round(hours)} hours`
  return `${num(Math.round(hours))} hours`
}

/** Extra inputs beyond the year blob. Each is optional; a missing one just drops its card. */
export interface WrappedContext {
  /** The previous year's blob, for the year-over-year card. */
  previous?: PeriodStats | null
  /** This year's month blobs, any order; months not yet built are simply absent. */
  months?: PeriodStats[]
  /** Every logged concert; filtered to the year here. */
  concerts?: { date: string; artists: string[] }[]
}

// The listening Worker buckets days at a fixed US Central offset (TZ_OFFSET_SECONDS);
// dates here use the same one so a card can't disagree with the period view by a day.
const TZ_OFFSET = -18_000
const dateFmt = new Intl.DateTimeFormat('en-US', { month: 'long', day: 'numeric', timeZone: 'UTC' })
/** Unix seconds → "March 4", in the Worker's day. */
export const formatDate = (uts: number) => dateFmt.format((uts + TZ_OFFSET) * 1000)

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** How many runners-up a leaderboard card lists under its winner. */
const RUNNERS_UP = 4

/** Months with fewer plays than this don't get to name an obsession. */
const MIN_MONTH_SCROBBLES = 30

/** Signed percent → "up 12%" / "down 8%" / "level". */
function change(pct: number): string {
  const rounded = Math.round(pct)
  if (rounded === 0) return 'level'
  return `${rounded > 0 ? 'up' : 'down'} ${Math.abs(rounded)}%`
}

const pctChange = (now: number, before: number) => (before ? ((now - before) / before) * 100 : null)

const days = (s: PeriodStats) => Math.max(1, s.activeDays + s.silentDays)

// Each card is skipped when its data is absent, so this returns a shorter deck rather than
// one with holes — a period from before enrichment simply has no genre or time card.
export function buildCards(stats: PeriodStats, ctx: WrappedContext = {}): Card[] {
  const cards: Card[] = []
  if (stats.scrobbles < MIN_SCROBBLES) return cards

  cards.push({
    kicker: 'I played',
    value: `${num(stats.scrobbles)} tracks`,
    detail: `across ${num(stats.artists)} artists and ${num(stats.albums)} albums.`,
  })

  if (stats.listening?.seconds > 0) {
    const days = stats.listening.seconds / 86_400
    const minutes = Math.round(stats.listening.seconds / 60)
    cards.push({
      kicker: 'That is',
      value: `${num(minutes)} minutes`,
      detail:
        days >= 1
          ? `${formatSpan(stats.listening.seconds)}, or ${days.toFixed(1)} days of music end to end.`
          : `${formatSpan(stats.listening.seconds)} of music, end to end.`,
    })
  }

  const yoy = yearOverYear(stats, ctx.previous)
  if (yoy) cards.push(yoy)

  if (stats.first) {
    cards.push({
      kicker: 'First play of the year',
      value: stats.first.track,
      detail: `${stats.first.artist} · ${formatDate(stats.first.uts)}.`,
    })
  }

  const topArtist = stats.top?.artists?.[0]
  if (topArtist) {
    cards.push({
      kicker: 'Most played artist',
      value: topArtist.name,
      detail: `${num(topArtist.count)} plays — ${topArtist.share}% of everything.`,
      list: stats.top.artists.slice(1, 1 + RUNNERS_UP).map((a) => ({ label: a.name, note: num(a.count) })),
    })
  }

  const hours = hoursVersusPlays(stats)
  if (hours) cards.push(hours)

  const topTrack = stats.top?.tracks?.[0]
  if (topTrack) {
    cards.push({
      kicker: 'On repeat',
      value: topTrack.track,
      detail: `${topTrack.artist} · ${num(topTrack.count)} plays.`,
      list: stats.top.tracks
        .slice(1, 1 + RUNNERS_UP)
        .map((t) => ({ label: t.track, sub: t.artist, note: num(t.count) })),
    })
  }

  const topAlbum = stats.top?.albums?.[0]
  if (topAlbum) {
    cards.push({
      kicker: 'Most played record',
      value: topAlbum.album,
      detail: `${topAlbum.artist} · ${num(topAlbum.count)} plays.`,
      list: stats.top.albums
        .slice(1, 1 + RUNNERS_UP)
        .map((a) => ({ label: a.album, sub: a.artist, note: num(a.count) })),
    })
  }

  const monthly = monthByMonth(stats, ctx.months)
  if (monthly) cards.push(monthly)

  // Only speak about genre when most of the period is classified — a leading
  // genre drawn from 12% coverage is not a fact about the year.
  if (stats.genreCoverage >= 50 && stats.genres?.[0]) {
    cards.push({
      kicker: 'My sound',
      value: titleCase(stats.genres[0].name),
      detail: `${stats.genres[0].share}% of my classified plays.`,
    })
  }

  const era = eraCard(stats)
  if (era) cards.push(era)

  if (stats.discovery?.artists > 0) {
    cards.push({
      kicker: 'New to me',
      value: `${num(stats.discovery.artists)} artists`,
      detail: `heard for the first time.`,
    })
  }

  const back = stats.discovery?.returning ?? []
  if (back.length) {
    cards.push({
      kicker: 'Welcome back',
      value: back[0].name,
      detail: `back after ${formatGap(back[0].gapDays)} away.`,
      list: back.slice(1, 1 + RUNNERS_UP).map((r) => ({ label: r.name, note: formatGap(r.gapDays) })),
    })
  }

  const live = seenLive(stats, ctx.concerts)
  if (live) cards.push(live)

  if (stats.peakHour !== null && stats.peakWeekday !== null) {
    cards.push({
      kicker: 'My moment',
      value: `${WEEKDAYS[stats.peakWeekday]}s at ${formatHour(stats.peakHour)}`,
      detail: 'when I listened most.',
    })
  }

  if (stats.origins?.countries?.length >= 2 && stats.origins.coverage >= 50) {
    const top = stats.origins.countries[0]
    cards.push({
      kicker: 'From',
      value: `${stats.origins.countries.length}+ countries`,
      detail: `mostly ${countryLabel(top.code)} at ${top.share}%.`,
    })
  }

  if (stats.busiestDay) {
    cards.push({
      kicker: 'My biggest day',
      value: num(stats.busiestDay.count),
      detail: `tracks on ${stats.busiestDay.date}.`,
    })
  }

  const longest = stats.sessions?.longest
  if (longest && longest.tracks >= 20) {
    cards.push({
      kicker: 'Longest sitting',
      value: `${num(longest.tracks)} tracks`,
      detail: longest.topArtist ? `mostly ${longest.topArtist}.` : 'without a real break.',
    })
  }

  const milestone = milestoneCard(stats)
  if (milestone) cards.push(milestone)

  // The closing bookend. "So far" while the year is still running — it isn't the last yet.
  if (stats.last) {
    cards.push({
      kicker: stats.complete ? 'Last play of the year' : 'Latest play',
      value: stats.last.track,
      detail: `${stats.last.artist} · ${formatDate(stats.last.uts)}.`,
    })
  }

  return cards
}

// Per day, not totals: the current year is partial, and "down 25% on last year" in
// December would just be measuring the missing weeks.
function yearOverYear(stats: PeriodStats, previous: PeriodStats | null | undefined): Card | null {
  if (!previous || previous.scrobbles < MIN_SCROBBLES) return null
  const plays = pctChange(stats.scrobbles / days(stats), previous.scrobbles / days(previous))
  if (plays === null) return null
  const minutes =
    stats.listening?.seconds && previous.listening?.seconds
      ? pctChange(stats.listening.seconds / days(stats), previous.listening.seconds / days(previous))
      : null
  const thenTop = previous.top?.artists?.[0]?.name
  const nowTop = stats.top?.artists?.[0]?.name
  const parts = [minutes !== null ? `minutes a day ${change(minutes)}` : null]
  if (thenTop && nowTop) {
    parts.push(thenTop === nowTop ? `${nowTop} on top both years` : `top artist went from ${thenTop} to ${nowTop}`)
  }
  const detail = parts.filter(Boolean).join('; ')
  return {
    kicker: `Versus ${previous.key}`,
    value: `Plays a day ${change(plays)}`,
    detail: detail ? `${titleCase(detail)}.` : undefined,
  }
}

// Plays and hours rank artists differently when one makes long songs; that gap is the
// interesting part, so this card only appears when it's real (two or more places).
function hoursVersusPlays(stats: PeriodStats): Card | null {
  const byTime = stats.listening?.topByTime ?? []
  const byPlays = (stats.top?.artists ?? []).map((a) => a.name)
  for (let i = 0; i < Math.min(byTime.length, 5); i++) {
    const playRank = byPlays.indexOf(byTime[i].name)
    // Absent from the play chart counts as far below it.
    const gap = playRank === -1 ? Infinity : playRank - i
    if (gap >= 2) {
      return {
        kicker: 'Most hours, not most plays',
        value: byTime[i].name,
        detail:
          `#${i + 1} by time (${formatSpan(byTime[i].seconds)}) but ` +
          (playRank === -1 ? 'outside my top plays' : `only #${playRank + 1} by plays`) +
          ' — long songs.',
      }
    }
  }
  return null
}

function monthByMonth(stats: PeriodStats, months: PeriodStats[] | undefined): Card | null {
  const year = stats.key
  const byKey = new Map(
    (months ?? [])
      .filter((m) => m.key.startsWith(`${year}-`) && m.scrobbles >= MIN_MONTH_SCROBBLES && m.top?.artists?.[0])
      .map((m) => [m.key, m]),
  )
  // Fewer than three months isn't a year's arc.
  if (byKey.size < 3) return null
  const latest = [...byKey.keys()].sort().at(-1)

  // Every month gets a slot, so the year reads Jan to Dec; one with no data yet (or too few
  // plays to call) holds a dash rather than vanishing and shifting the rest.
  const list = MONTHS.map((name, i) => {
    const m = byKey.get(`${year}-${String(i + 1).padStart(2, '0')}`)
    if (!m) return { label: '—', note: name }
    const sub = !m.complete && m.key === latest ? 'so far' : undefined
    return { label: m.top.artists[0].name, note: name, ...(sub && { sub }) }
  })
  const distinct = new Set([...byKey.values()].map((m) => m.top.artists[0].name)).size
  return {
    kicker: 'Month by month',
    value: distinct === 1 ? byKey.values().next().value!.top.artists[0].name : `${distinct} obsessions`,
    detail: distinct === 1 ? 'topped every single month.' : 'my most played artist, each month.',
    list,
    wide: true,
  }
}

// `decades` is when each artist *began*, not when the record came out, so the copy
// says "artists who started" rather than "music from".
function eraCard(stats: PeriodStats): Card | null {
  const decades = stats.origins?.decades ?? []
  if (stats.origins?.coverage < 50 || decades.length < 2) return null
  const top = [...decades].sort((a, b) => b.share - a.share)[0]
  if (!top || top.share < 25) return null
  return {
    kicker: 'My era',
    value: `The ${top.decade}s`,
    detail: `${top.share}% of my plays were by artists who got their start then.`,
  }
}

function milestoneCard(stats: PeriodStats): Card | null {
  const ms = stats.milestones ?? []
  if (!ms.length) return null
  // The roundest one wins (100,000 over 95,000); ties go to the latest.
  const roundness = (n: number) => {
    let r = 0
    while (n % 10 === 0 && n > 0) {
      n /= 10
      r++
    }
    return r
  }
  const best = [...ms].sort((a, b) => roundness(b.n) - roundness(a.n) || b.n - a.n)[0]
  return {
    kicker: 'Milestone',
    value: `Scrobble #${num(best.n)}`,
    detail: `${best.track} by ${best.artist}, ${formatDate(best.uts)}.`,
  }
}

function seenLive(stats: PeriodStats, concerts: WrappedContext['concerts']): Card | null {
  const shows = (concerts ?? []).filter((c) => c.date.startsWith(`${stats.key}-`))
  if (!shows.length) return null
  const seen = new Set(shows.flatMap((c) => c.artists.map((a) => a.toLowerCase())))
  const topTen = (stats.top?.artists ?? []).slice(0, 10)
  const live = topTen.filter((a) => seen.has(a.name.toLowerCase())).map((a) => a.name)
  const showWord = shows.length === 1 ? 'show' : 'shows'
  if (!live.length) {
    return { kicker: 'Seen live', value: `${num(shows.length)} ${showWord}`, detail: 'logged this year.' }
  }
  return {
    kicker: 'Seen live',
    value: `${live.length} of my top 10`,
    detail: `across ${num(shows.length)} ${showWord}: ${live.join(', ')}.`,
  }
}

/** 2041 → "5 years": whole years, plain words over precision. */
export function formatGap(days: number): string {
  const years = days / 365
  if (years >= 2) return `${Math.floor(years)} years`
  if (years >= 1) return 'over a year'
  return `${Math.round(days / 30)} months`
}

/** Minimal country labelling — the full table lives in the period view. */
const COUNTRIES: Record<string, string> = {
  US: 'the United States',
  GB: 'the United Kingdom',
  AU: 'Australia',
  CA: 'Canada',
  IE: 'Ireland',
  JP: 'Japan',
  SE: 'Sweden',
  DE: 'Germany',
  FR: 'France',
  NZ: 'New Zealand',
}

const countryLabel = (code: string) => COUNTRIES[code] ?? code
