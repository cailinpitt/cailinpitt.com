// D1 reads for the chess API: games rolled up per day and kind at query time.
// A page is an indexed range over a few weeks of games, behind the edge cache.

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
