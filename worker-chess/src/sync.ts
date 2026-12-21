// The hourly pull: this month's archive (and last month's, until it has been
// read once after closing) → D1. Older history comes from
// scripts/chess-backfill.mjs.
//
// The ETag is what keeps a quiet hour cheap: a 304 means nothing to download or
// parse. Games are INSERT OR IGNORE on their uuid, and only those from the last
// stored day onwards are offered, so a run stays well inside the free plan's
// limits however busy the month has been.

import { recentMonths, toRow, type ArchiveGame, type GameRow } from './games'

// D1 caps bound parameters at 100 per query; each game binds 16.
const ROWS_PER_INSERT = 6

/** How far behind the newest stored game to re-offer. */
const OVERLAP = 24 * 60 * 60

export interface SyncResult {
  /** Games the archives returned (0 when unchanged). */
  seen: number
  added: number
}

async function insertGames(db: D1Database, rows: GameRow[]): Promise<number> {
  const statements: D1PreparedStatement[] = []
  for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
    const chunk = rows.slice(i, i + ROWS_PER_INSERT)
    statements.push(
      db
        .prepare(
          `INSERT OR IGNORE INTO games (
             id, end_time, day, kind, rated, result, rating,
             opponent, opponent_rating, duration, opening, eco_code,
             termination, last_move, moves, tournament
           )
           VALUES ${chunk.map(() => '(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').join(',')}
           RETURNING id`,
        )
        .bind(
          ...chunk.flatMap((r) => [
            r.id,
            r.endTime,
            r.day,
            r.kind,
            r.rated ? 1 : 0,
            r.result,
            r.rating,
            r.opponent,
            r.opponentRating,
            r.duration,
            r.opening,
            r.ecoCode,
            r.termination,
            r.lastMove,
            r.moves,
            r.tournament,
          ]),
        ),
    )
  }
  if (!statements.length) return 0
  const written = await db.batch<{ id: string }>(statements)
  return written.reduce((n, r) => n + (r.results?.length ?? 0), 0)
}

export async function sync(env: Env, now = new Date()): Promise<SyncResult> {
  const result: SyncResult = { seen: 0, added: 0 }
  const [previous, current] = recentMonths(now)

  for (const month of [previous, current]) {
    const state = await env.DB.prepare('SELECT etag, final FROM months WHERE month = ?1')
      .bind(month)
      .first<{ etag: string | null; final: number }>()
    if (state?.final) continue

    // Chess.com asks API clients to identify themselves, and to go one at a time.
    const res = await fetch(`https://api.chess.com/pub/player/${env.CHESS_USER}/games/${month}`, {
      headers: {
        'user-agent': 'cailinpitt.com chess sync',
        ...(state?.etag && { 'if-none-match': state.etag }),
      },
    })

    let etag = state?.etag ?? null
    if (res.status === 200) {
      const { games } = (await res.json()) as { games: ArchiveGame[] }
      const newest = await env.DB.prepare('SELECT MAX(end_time) AS t FROM games').first<{ t: number | null }>()
      const since = (newest?.t ?? 0) - OVERLAP
      const rows = games
        .filter((g) => g.end_time >= since)
        .map((g) => toRow(g, env.CHESS_USER))
        .filter((r): r is GameRow => r !== null)
      result.seen += games.length
      result.added += await insertGames(env.DB, rows)
      etag = res.headers.get('etag')
    } else if (res.status !== 304 && res.status !== 404) {
      // 404 is a month with no games.
      throw new Error(`Chess.com ${res.status} for ${month}`)
    }

    // A day's grace after the month ends before it is considered closed.
    const final = month === previous && now.getUTCDate() > 1 ? 1 : 0
    // A 304 on an open month changes nothing, so write nothing.
    if (res.status === 304 && !final) continue
    await env.DB.prepare(
      `INSERT INTO months (month, etag, final, synced_at) VALUES (?1, ?2, ?3, ?4)
       ON CONFLICT(month) DO UPDATE SET etag = excluded.etag, final = excluded.final,
         synced_at = excluded.synced_at`,
    )
      .bind(month, etag, final, Math.floor(now.getTime() / 1000))
      .run()
  }

  return result
}
