// Client for the listening API (the Cloudflare Worker in /worker). The page is
// prerendered as a static shell and fetches this data in the browser.

import { currentKey } from './periodKeys'

const API_BASE = import.meta.env.VITE_LISTENING_API ?? 'https://listening.cailinpitt.com'

export interface NowPlaying {
  track: string
  artist: string
  album: string | null
  image: string | null
}
export interface Scrobble extends NowPlaying {
  uts: number
}
export interface ArtistStat {
  name: string
  count: number
  image: string | null
}
export interface AlbumStat {
  album: string
  artist: string
  count: number
  image: string | null
}
export interface TrackStat {
  track: string
  artist: string
  count: number
  image: string | null
}
export interface StatWindow {
  scrobbles: number
  artists: number
  albums: number
  tracks: number
  perDay: number
  /** Minutes of music, extrapolated over plays of unknown length. Absent on an older Worker. */
  minutes?: number
  topArtists: ArtistStat[]
  topAlbums: AlbumStat[]
  topTracks: TrackStat[]
}
export interface DayLog {
  // YYYY-MM-DD. Bucketed by the Worker against a fixed US Central offset, so
  // this is Cailin's calendar day; times inside it render in the viewer's zone.
  date: string
  count: number
  tracks: Scrobble[]
}
// A day with its track list folded away — what /timeline reads, since the full log was
// ~93% of the bundle it used to pull. The Worker does the fold so the pages can't disagree.
export interface CompactDay {
  date: string
  count: number
  topArtist: string | null
}

/** The round-number scrobble that landed this day, if one did — every 5,000th play, all-time. */
export interface Milestone {
  n: number
  uts: number
  track: string
  artist: string
}

/** CompactDay plus the day's own highlights — what /timeline's permalink reads. */
export interface DayHighlights extends CompactDay {
  milestone: Milestone | null
  /** The longest-silent artist heard again this day, if any (365+ day gap). */
  returning: { name: string; gapDays: number } | null
}
export interface Heatmap {
  from: string
  to: string
  days: Record<string, number>
}
export interface Bundle {
  updatedAt: number
  user: string
  totalScrobbles: number
  nowPlaying: NowPlaying | null
  lastPlayed: Scrobble | null
  windows: Record<'7d' | '30d', StatWindow>
  heatmap: Heatmap
  recentDays: DayLog[]
  nextBefore: number | null
  /** Current-year projection carried by the bundle (see Bundle in the Worker's stats.ts). Optional: older Workers omit it. */
  year?: {
    key: string
    scrobbles: number
    artists: number
    hours: number
    /** Absent on an older Worker; fall back to hours × 60. */
    minutes?: number
    newArtists: number
    topGenre: string | null
  } | null
}

export type WindowKey = '7d' | '30d'

export interface OnThisDayYear {
  year: number
  count: number
  topArtist: string | null
  tracks: Scrobble[]
}

export interface OnThisDay {
  date: string
  years: OnThisDayYear[]
}

export async function fetchOnThisDay(signal?: AbortSignal): Promise<OnThisDay> {
  const res = await fetch(`${API_BASE}/on-this-day.json`, { signal })
  if (!res.ok) throw new Error(`Listening API ${res.status}`)
  return res.json() as Promise<OnThisDay>
}

// Period stats (week/month/year/all time): one blob per period, precomputed by the Worker's
// cron. A period that hasn't been computed yet 404s rather than triggering a scan.

export type PeriodKind = 'w' | 'm' | 'y' | 'all'

// The card every /listening sub-page shares — per-period cards added ~6min to every build
// for images nobody shares (hundreds of weeks/months). Wrapped pages are the exception and
// keep their own cards; there are only six and people do share those.
export const LISTENING_OG_CARD = '/og/listening.jpg'

export interface RankedArtist {
  name: string
  count: number
  share: number
  image: string | null
  /** Rank on the *previous period's chart*, or null if it wasn't on it. */
  prevRank: number | null
  /** First ever heard in this period. Absent on blobs built before this existed. */
  isNew?: boolean
}
export interface RankedAlbum extends Omit<RankedArtist, 'name'> {
  album: string
  artist: string
}
export interface RankedTrack extends Omit<RankedArtist, 'name'> {
  track: string
  artist: string
}
export interface SeriesPoint {
  key: string
  label: string
  count: number
}
export interface Session {
  start: number
  end: number
  tracks: number
  topArtist: string | null
}
export interface Run {
  artist: string
  album?: string
  start: number
  tracks: number
  distinct: number
}
export interface Milestone {
  n: number
  uts: number
  track: string
  artist: string
}

export interface PeriodStats {
  kind: PeriodKind
  key: string
  label: string
  start: number
  end: number
  complete: boolean
  computedAt: number

  scrobbles: number
  artists: number
  albums: number
  tracks: number
  perDay: number
  activeDays: number
  silentDays: number

  top: { artists: RankedArtist[]; albums: RankedAlbum[]; tracks: RankedTrack[] }

  /** When the listening happened. */
  clock: number[] // 24, local hour
  weekdays: number[] // 7, Monday first
  grid: number[] // 168, weekday * 24 + hour
  peakHour: number | null
  quietestHour: number | null
  peakWeekday: number | null
  weekendShare: number
  lateNightShare: number

  series: SeriesPoint[]
  busiestDay: { date: string; count: number } | null
  busiestHour: { hour: number; count: number } | null

  streaks: { longest: number; longestSilence: number }
  sessions: { count: number; avgTracks: number; longest: Session | null }
  binges: Run[]
  albumListens: Run[]

  loyalty: {
    repeatRate: number
    top10Share: number
    effectiveArtists: number
    obsession: { track: string; artist: string; count: number; date: string } | null
  }

  curios: {
    remix: number
    live: number
    acoustic: number
    collab: number
    longestTitle: { track: string; artist: string } | null
  }

  /** Genres (Tier B). Shares are of *classified* plays, not all plays, so they sum to 100 regardless of enrichment progress — see `genreCoverage`. */
  genres: { name: string; count: number; share: number }[]
  newGenres: string[]
  genreDiversity: number
  genreSeries: { key: string; label: string; genres: Record<string, number> }[]
  genreCoverage: number

  /** Artist origin and era (Tier D). Country shares are of plays with a *known* country, like genres — see `coverage`. */
  origins: {
    countries: { code: string; count: number; share: number }[]
    decades: { decade: number; count: number; share: number }[]
    groupShare: number
    soloShare: number
    coverage: number
  }

  /** Listening time (Tier C). `seconds` is extrapolated over unknown durations. */
  listening: {
    seconds: number
    coverage: number
    avgTrackSeconds: number
    topByTime: { name: string; seconds: number }[]
    longest: { track: string; artist: string; seconds: number } | null
  }

  /** What was playing during a logged activity (Tier F). */
  moving: {
    plays: number
    share: number
    activities: number
    byKind: { kind: string; count: number }[]
    topArtists: { name: string; count: number }[]
    topTracks: { track: string; artist: string; count: number }[]
  }

  milestones: Milestone[]
  first: Scrobble | null
  last: Scrobble | null

  discovery: {
    artists: number
    albums: number
    tracks: number
    rate: number
    newArtists: { name: string; uts: number }[]
    /** Artists back after a year or more away. */
    returning: { name: string; gapDays: number }[]
  }
  abandoned: string[]
  delta: {
    scrobbles: number | null
    artists: number | null
    tracks: number | null
    perDay: number | null
  }
}

/** Which period blobs exist, for the navigator. */
export interface PeriodIndex {
  w: string[]
  m: string[]
  y: string[]
  all: boolean
}

/** Thrown when a period is valid but the cron hasn't built it yet. */
export class PeriodNotReady extends Error {
  constructor() {
    super('period not ready')
    this.name = 'PeriodNotReady'
  }
}

// Completed periods are baked into the build as static assets (scripts/bake-listening.mjs),
// costing no Worker request. Try the local copy first, fall back to the API on a miss.
async function fetchPeriodBlob(kind: PeriodKind, key: string, signal?: AbortSignal) {
  // Only completed periods are baked, so skip the local path for the live (current) period.
  const isLive = kind === 'all' || key === currentKey(kind)
  if (!isLive) {
    const local = await fetch(`/listening-data/${kind}/${key}.json`, { signal }).catch(() => null)
    // `ok` isn't enough: an SPA fallback (dev server included) answers a 200 with index.html
    // for unknown paths, so require JSON content-type to confirm the bake actually produced this.
    if (local?.ok && local.headers.get('content-type')?.includes('json')) return local
  }
  return fetch(`${API_BASE}/p/${kind}/${key}.json`, { signal })
}

export async function fetchPeriod(
  kind: PeriodKind,
  key: string,
  signal?: AbortSignal,
): Promise<PeriodStats> {
  const res = await fetchPeriodBlob(kind, key, signal)
  if (res.status === 404) throw new PeriodNotReady()
  if (!res.ok) throw new Error(`Listening API ${res.status}`)
  return res.json() as Promise<PeriodStats>
}

export async function fetchPeriodIndex(signal?: AbortSignal): Promise<PeriodIndex> {
  const res = await fetch(`${API_BASE}/periods.json`, { signal })
  if (!res.ok) throw new Error(`Listening API ${res.status}`)
  return res.json() as Promise<PeriodIndex>
}

/** Lightweight now-playing payload for the homepage bar (see /now.json). */
export interface NowState {
  nowPlaying: NowPlaying | null
  lastPlayed: Scrobble | null
  /** All-time scrobbles from Last.fm's own total, no COUNT(*) — cheap enough for this endpoint. Optional so older Workers can omit it rather than read as zero. */
  totalScrobbles?: number
  updatedAt: number
}

export async function fetchNow(signal?: AbortSignal): Promise<NowState> {
  const res = await fetch(`${API_BASE}/now.json`, { signal })
  if (!res.ok) throw new Error(`Listening API ${res.status}`)
  return res.json() as Promise<NowState>
}

/** 90 daily scrobble counts for the homepage sparkline (see /sparkline.json). */
export interface Sparkline {
  /** YYYY-MM-DD of the first (oldest) count. */
  from: string
  days: number[]
}

export async function fetchSparkline(signal?: AbortSignal): Promise<Sparkline> {
  const res = await fetch(`${API_BASE}/sparkline.json`, { signal })
  if (!res.ok) throw new Error(`Listening API ${res.status}`)
  return res.json() as Promise<Sparkline>
}

export async function fetchBundle(signal?: AbortSignal): Promise<Bundle> {
  const res = await fetch(`${API_BASE}/listening.json`, { signal })
  if (!res.ok) throw new Error(`Listening API ${res.status}`)
  return res.json() as Promise<Bundle>
}

// Fetched on demand, not precomputed — nothing is spent unless a visitor expands an activity.
// A finished window is immutable, so it caches at the edge for a day.
export async function fetchDuring(
  from: number,
  to: number,
  signal?: AbortSignal,
): Promise<Scrobble[]> {
  const res = await fetch(`${API_BASE}/during?from=${from}&to=${to}`, { signal })
  if (!res.ok) throw new Error(`Listening API ${res.status}`)
  const data = (await res.json()) as { tracks?: Scrobble[] }
  return data.tracks ?? []
}

// Used by /moving to decide which activities get an expander — one request instead of one
// per activity. Returns [] on failure, so a hiccup hides expanders rather than breaking the page.
export async function fetchDuringCounts(
  windows: { from: number; to: number }[],
  signal?: AbortSignal,
): Promise<number[]> {
  if (!windows.length) return []
  const spec = windows.map((w) => `${w.from}-${w.to}`).join(',')
  try {
    const res = await fetch(`${API_BASE}/during-counts?w=${spec}`, { signal })
    if (!res.ok) return []
    const data = (await res.json()) as { counts?: number[] }
    return data.counts ?? []
  } catch {
    return []
  }
}

export async function fetchOlderDays(
  before: number,
  limit = 5,
  signal?: AbortSignal,
): Promise<{ days: DayLog[]; nextBefore: number | null }> {
  const res = await fetch(`${API_BASE}/days?before=${before}&limit=${limit}`, { signal })
  if (!res.ok) throw new Error(`Listening API ${res.status}`)
  return res.json() as Promise<{ days: DayLog[]; nextBefore: number | null }>
}

/** /timeline's first page: the same days as the bundle, without the tracks. */
export async function fetchTimelineDays(
  signal?: AbortSignal,
): Promise<{ days: CompactDay[]; nextBefore: number | null }> {
  const res = await fetch(`${API_BASE}/timeline.json`, { signal })
  if (!res.ok) throw new Error(`Listening API ${res.status}`)
  return res.json() as Promise<{ days: CompactDay[]; nextBefore: number | null }>
}

export async function fetchTimelineDay(
  date: string,
  signal?: AbortSignal,
): Promise<DayHighlights | null> {
  const res = await fetch(`${API_BASE}/day.json?date=${date}`, { signal })
  if (!res.ok) throw new Error(`Listening API ${res.status}`)
  return res.json() as Promise<DayHighlights | null>
}

/** Older pages of the same, for "load older" on /timeline. */
export async function fetchOlderCompactDays(
  before: number,
  limit = 5,
  signal?: AbortSignal,
): Promise<{ days: CompactDay[]; nextBefore: number | null }> {
  const res = await fetch(`${API_BASE}/days?before=${before}&limit=${limit}&compact=1`, { signal })
  if (!res.ok) throw new Error(`Listening API ${res.status}`)
  return res.json() as Promise<{ days: CompactDay[]; nextBefore: number | null }>
}

// Search links, not exact-track deep links, so every song resolves with no API keys or
// per-track lookups.

export const spotifySearchUrl = (query: string) =>
  `https://open.spotify.com/search/${encodeURIComponent(query)}`

export const appleMusicSearchUrl = (query: string) =>
  `https://music.apple.com/search?term=${encodeURIComponent(query)}`

export const trackQuery = (artist: string, track: string) => `${artist} ${track}`
export const albumQuery = (artist: string, album: string) => `${artist} ${album}`

// Shared with /reading, so it lives in datetime.ts; re-exported since this is where the
// listening page has always imported it from.

export { formatDayLabel, formatNumber, formatRelative, formatTime } from './datetime'
