// D1 reads for the chess API: games rolled up per day and kind at query time
// for /timeline, plus the /chess page's stats and paginated game log.

/** Days per page, and the ceiling on what a caller may ask for. */
export const DAY_PAGE = 30
const MAX_DAY_PAGE = 100

export interface ChessKind {
  kind: string
  games: number
  wins: number
  losses: number
  draws: number
  /** After the day's last rated game; null when none was rated. */
  rating: number | null
  /** Against the last rated game before this day; null without both. */
  change: number | null
}

export interface ChessDay {
  date: string
  kinds: ChessKind[]
}

export interface ChessPage {
  days: ChessDay[]
  /** Pass back as ?before=. Null means the history is done. */
  nextCursor: string | null
}

interface Row {
  day: string
  kind: string
  games: number
  wins: number
  losses: number
  draws: number
  rating: number | null
  previous: number | null
}

/** Every day from `from` to `to` inclusive, newest first. */
async function fetchRange(db: D1Database, from: string, to: string): Promise<ChessDay[]> {
  const { results } = await db
    .prepare(
      `WITH d AS (
         SELECT day, kind, COUNT(*) AS games,
                SUM(result = 'win') AS wins,
                SUM(result = 'loss') AS losses,
                SUM(result = 'draw') AS draws
         FROM games WHERE day >= ?1 AND day <= ?2
         GROUP BY day, kind
       )
       SELECT d.*,
         (SELECT rating FROM games g WHERE g.kind = d.kind AND g.rated = 1 AND g.day = d.day
          ORDER BY g.end_time DESC LIMIT 1) AS rating,
         (SELECT rating FROM games g WHERE g.kind = d.kind AND g.rated = 1 AND g.day < d.day
          ORDER BY g.day DESC, g.end_time DESC LIMIT 1) AS previous
       FROM d ORDER BY day DESC, games DESC, kind`,
    )
    .bind(from, to)
    .all<Row>()

  const days: ChessDay[] = []
  for (const r of results ?? []) {
    let day = days[days.length - 1]
    if (day?.date !== r.day) days.push((day = { date: r.day, kinds: [] }))
    day.kinds.push({
      kind: r.kind,
      games: r.games,
      wins: r.wins,
      losses: r.losses,
      draws: r.draws,
      rating: r.rating,
      change: r.rating != null && r.previous != null ? r.rating - r.previous : null,
    })
  }
  return days
}

/** The newest `limit` days played before `before` (exclusive). */
export async function fetchDays(db: D1Database, before: string | null, limit = DAY_PAGE): Promise<ChessPage> {
  const size = Math.min(Math.max(1, limit), MAX_DAY_PAGE)
  // One extra to learn whether there is an older page.
  const { results } = await db
    .prepare('SELECT DISTINCT day FROM games WHERE day < ?1 ORDER BY day DESC LIMIT ?2')
    .bind(before ?? '9999', size + 1)
    .all<{ day: string }>()
  const dates = (results ?? []).map((r) => r.day)
  const page = dates.slice(0, size)
  if (!page.length) return { days: [], nextCursor: null }

  const oldest = page[page.length - 1]
  return {
    days: await fetchRange(db, oldest, page[0]),
    nextCursor: dates.length > size ? oldest : null,
  }
}

export async function fetchDay(db: D1Database, date: string): Promise<ChessDay[]> {
  return fetchRange(db, date, date)
}

// ---------------------------------------------------------------------------
// /chess: the stats bundle and the game log.

export interface KindStat {
  kind: string
  games: number
  wins: number
  losses: number
  draws: number
  /** After the kind's last rated game. */
  rating: number | null
  /** The highest rating the kind has ever reached. */
  peak: number | null
  /** One point per UTC day played, oldest first; the final point is `rating`. */
  history: { time: number; rating: number }[]
}

export interface OpeningStat {
  opening: string
  ecoCode: string | null
  games: number
  wins: number
  losses: number
  draws: number
}

export interface MoveStat {
  move: string
  games: number
}

export interface TerminationStat {
  result: 'win' | 'loss' | 'draw'
  termination: string
  games: number
}

export interface Streaks {
  longestWins: number
  longestLosses: number
  /** The run of wins or losses the log currently ends in; null on a draw. */
  current: { result: 'win' | 'loss'; length: number } | null
}

export interface ChessStats {
  games: number
  wins: number
  losses: number
  draws: number
  /** Unix seconds of the first and last stored games. */
  first: number | null
  last: number | null
  /** `average` over games under an hour (dailies run days and would swamp it);
   *  `longest` over all of them. Null when no game has a PGN clock. */
  duration: { average: number; longest: number } | null
  kinds: KindStat[]
  openings: OpeningStat[]
  winningMoves: MoveStat[]
  losingMoves: MoveStat[]
  terminations: TerminationStat[]
  streaks: Streaks
}

interface SeriesRow {
  end_time: number
  kind: string
  rated: number
  result: string
  rating: number
}

/** The time classes in display order; variants sort after them. */
const KIND_ORDER = ['bullet', 'blitz', 'rapid', 'daily']

/**
 * Longest and current streaks over a result series in time order. A draw
 * breaks a run, so `current` is null when the log ends in a draw.
 */
export function streaksOf(results: string[]): Streaks {
  let longestWins = 0
  let longestLosses = 0
  let run = 0
  let previous: string | null = null
  for (const result of results) {
    run = result === previous ? run + 1 : 1
    previous = result
    if (result === 'win' && run > longestWins) longestWins = run
    if (result === 'loss' && run > longestLosses) longestLosses = run
  }
  let current: Streaks['current'] = null
  const last = results[results.length - 1]
  if (last === 'win' || last === 'loss') {
    let length = 0
    for (let i = results.length - 1; i >= 0 && results[i] === last; i--) length++
    current = { result: last, length }
  }
  return { longestWins, longestLosses, current }
}

/**
 * A rated series → one point per UTC day (that day's last rating), thinned to
 * at most `max` points, keeping the newest.
 */
export function dailyHistory(
  points: { time: number; rating: number }[],
  max = 366,
): { time: number; rating: number }[] {
  const byDay = new Map<number, { time: number; rating: number }>()
  for (const point of points) byDay.set(Math.floor(point.time / 86_400), point)
  const days = [...byDay.values()].sort((a, b) => a.time - b.time)
  if (days.length <= max) return days
  const stride = Math.ceil(days.length / max)
  const thinned = days.filter((_, i) => i % stride === 0)
  const last = days[days.length - 1]
  if (thinned[thinned.length - 1] !== last) {
    // Adding the newest point must not push past `max`.
    if (thinned.length === max) thinned.splice(-1)
    thinned.push(last)
  }
  return thinned
}

/** The whole stats bundle, for the /chess page. */
export async function fetchStats(db: D1Database): Promise<ChessStats> {
  const totals = await db
    .prepare(
      `SELECT COUNT(*) AS games,
              SUM(result = 'win') AS wins,
              SUM(result = 'loss') AS losses,
              SUM(result = 'draw') AS draws,
              MIN(end_time) AS first,
              MAX(end_time) AS last,
              AVG(CASE WHEN duration < 3600 THEN duration END) AS averageDuration,
              MAX(duration) AS longestDuration
       FROM games`,
    )
    .first<{
      games: number
      wins: number | null
      losses: number | null
      draws: number | null
      first: number | null
      last: number | null
      averageDuration: number | null
      longestDuration: number | null
    }>()

  const [openings, winning, losing, terminations, series] = await Promise.all([
    db
      .prepare(
        `SELECT opening, MIN(eco_code) AS ecoCode,
                COUNT(*) AS games,
                SUM(result = 'win') AS wins,
                SUM(result = 'loss') AS losses,
                SUM(result = 'draw') AS draws
         FROM games WHERE opening IS NOT NULL
         GROUP BY opening
         ORDER BY games DESC, opening
         LIMIT 25`,
      )
      .all<OpeningStat>(),
    db
      .prepare(
        `SELECT last_move AS move, COUNT(*) AS games
         FROM games WHERE result = 'win' AND last_move IS NOT NULL
         GROUP BY last_move ORDER BY games DESC, last_move
         LIMIT 15`,
      )
      .all<MoveStat>(),
    db
      .prepare(
        `SELECT last_move AS move, COUNT(*) AS games
         FROM games WHERE result = 'loss' AND last_move IS NOT NULL
         GROUP BY last_move ORDER BY games DESC, last_move
         LIMIT 15`,
      )
      .all<MoveStat>(),
    db
      .prepare(
        `SELECT result, termination, COUNT(*) AS games
         FROM games WHERE termination IS NOT NULL
         GROUP BY result, termination
         ORDER BY games DESC`,
      )
      .all<TerminationStat>(),
    db.prepare('SELECT end_time, kind, rated, result, rating FROM games ORDER BY end_time, id').all<SeriesRow>(),
  ])

  // The kinds roll up from the series: the record, the peak, and the history
  // all read from one place.
  const seriesRows = series?.results ?? []
  const byKind = new Map<string, { games: number; wins: number; losses: number; draws: number; points: { time: number; rating: number }[] }>()
  for (const row of seriesRows) {
    let kind = byKind.get(row.kind)
    if (!kind) byKind.set(row.kind, (kind = { games: 0, wins: 0, losses: 0, draws: 0, points: [] }))
    kind.games++
    if (row.result === 'win') kind.wins++
    else if (row.result === 'loss') kind.losses++
    else kind.draws++
    if (row.rated) kind.points.push({ time: row.end_time, rating: row.rating })
  }
  const ordered = [...byKind.entries()].sort((a, b) => {
    const ai = KIND_ORDER.indexOf(a[0])
    const bi = KIND_ORDER.indexOf(b[0])
    if (ai !== -1 || bi !== -1) {
      if (ai !== -1 && bi !== -1) return ai - bi
      return ai !== -1 ? -1 : 1
    }
    return a[0].localeCompare(b[0])
  })
  const kinds: KindStat[] = ordered.map(([kind, k]) => {
    const history = dailyHistory(k.points)
    return {
      kind,
      games: k.games,
      wins: k.wins,
      losses: k.losses,
      draws: k.draws,
      rating: history.length ? history[history.length - 1].rating : null,
      peak: k.points.length ? Math.max(...k.points.map((p) => p.rating)) : null,
      history,
    }
  })

  return {
    games: totals?.games ?? 0,
    wins: totals?.wins ?? 0,
    losses: totals?.losses ?? 0,
    draws: totals?.draws ?? 0,
    first: totals?.first ?? null,
    last: totals?.last ?? null,
    duration:
      totals?.averageDuration != null && totals.longestDuration != null
        ? { average: Math.round(totals.averageDuration), longest: totals.longestDuration }
        : null,
    kinds,
    openings: (openings?.results ?? []).map((o) => ({ ...o, wins: o.wins ?? 0, losses: o.losses ?? 0, draws: o.draws ?? 0 })),
    winningMoves: winning?.results ?? [],
    losingMoves: losing?.results ?? [],
    terminations: (terminations?.results ?? []) as TerminationStat[],
    streaks: streaksOf(seriesRows.map((r) => r.result)),
  }
}

// The game log, newest first.

export const GAME_PAGE = 50
const MAX_GAME_PAGE = 200

export interface GameLogRow {
  id: string
  /** Unix seconds. */
  time: number
  /** YYYY-MM-DD, America/Chicago — the date label as the timeline shows it. */
  day: string
  kind: string
  rated: boolean
  result: 'win' | 'loss' | 'draw'
  rating: number
  /** Against the previous rated game of this kind; null without one. */
  change: number | null
  opponent: string | null
  opponentRating: number | null
  opening: string | null
  termination: string | null
  duration: number | null
  tournament: string | null
}

export interface GamePage {
  games: GameLogRow[]
  nextCursor: string | null
}

interface LogRow {
  id: string
  end_time: number
  day: string
  kind: string
  rated: number
  result: string
  rating: number
  opponent: string | null
  opponent_rating: number | null
  opening: string | null
  termination: string | null
  duration: number | null
  tournament: string | null
  prev: number | null
}

export const encodeCursor = (time: number, id: string): string => `${time}:${id}`

/** "end_time:uuid" from the previous page; null when unparseable. */
export function decodeCursor(cursor: string): { time: number; id: string } | null {
  const i = cursor.indexOf(':')
  if (i < 1) return null
  const time = Number(cursor.slice(0, i))
  const id = cursor.slice(i + 1)
  if (!Number.isInteger(time) || time <= 0) return null
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) return null
  return { time, id }
}

/** The newest `limit` games before the cursor (exclusive). */
export async function fetchGames(db: D1Database, before: string | null, limit = GAME_PAGE): Promise<GamePage> {
  const size = Math.min(Math.max(1, limit), MAX_GAME_PAGE)
  const start = before ? decodeCursor(before) : null
  if (before && !start) throw new Error('bad cursor')
  const where = start ? 'WHERE (end_time, id) < (?1, ?2)' : ''
  const prepared = db
    .prepare(
      `WITH ranked AS (
         SELECT id, end_time, day, kind, rated, result, rating, opponent, opponent_rating,
                opening, termination, duration, tournament,
                LAG(rating) OVER (PARTITION BY kind, rated ORDER BY end_time, id) AS prev
         FROM games
       )
       SELECT * FROM ranked
       ${where}
       ORDER BY end_time DESC, id DESC
       LIMIT ?${start ? 3 : 1}`,
    )
  const { results } = start
    ? await prepared.bind(start.time, start.id, size + 1).all<LogRow>()
    : await prepared.bind(size + 1).all<LogRow>()

  const rows = (results ?? []).map((r) => ({
    id: r.id,
    time: r.end_time,
    day: r.day,
    kind: r.kind,
    rated: r.rated === 1,
    result: r.result as GameLogRow['result'],
    rating: r.rating,
    // LAG runs over the whole table, so a page boundary can't cut a change.
    change: r.rated === 1 && r.prev != null ? r.rating - r.prev : null,
    opponent: r.opponent,
    opponentRating: r.opponent_rating,
    opening: r.opening,
    termination: r.termination,
    duration: r.duration,
    tournament: r.tournament,
  }))
  return {
    games: rows.slice(0, size),
    nextCursor: rows.length > size ? encodeCursor(rows[rows.length - 1].time, rows[rows.length - 1].id) : null,
  }
}
