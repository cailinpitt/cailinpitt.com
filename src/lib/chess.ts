// Client for the chess API (Cloudflare Worker in /worker-chess). Interfaces mirror the
// Worker's by hand, like the other Workers' clients.

import { formatNumber } from './datetime'

const API_BASE = import.meta.env.VITE_CHESS_API ?? 'https://chess.cailinpitt.com'

export interface ChessKind {
  /** bullet | blitz | rapid | daily, or a variant such as chess960. */
  kind: string
  games: number
  wins: number
  losses: number
  draws: number
  /** After the day's last rated game; null when none was rated. */
  rating: number | null
  change: number | null
}

export interface ChessDay {
  /** YYYY-MM-DD, US Central. */
  date: string
  kinds: ChessKind[]
}

export interface ChessPage {
  days: ChessDay[]
  nextCursor: string | null
}

async function get<T>(path: string, signal?: AbortSignal): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, { signal })
  if (!res.ok) throw new Error(`Chess API ${res.status}`)
  return res.json() as Promise<T>
}

export const fetchChess = (signal?: AbortSignal) => get<ChessPage>('/days', signal)

export const fetchOlderChess = (before: string, signal?: AbortSignal) =>
  get<ChessPage>(`/days?before=${before}&limit=60`, signal)

export const fetchChessOnDate = (date: string, signal?: AbortSignal) =>
  get<{ days: ChessDay[] }>(`/days?date=${date}`, signal).then((d) => d.days)

const signed = (n: number) => (n > 0 ? `+${n}` : n < 0 ? `−${-n}` : '±0')

/** "1155 (+12)", or null for a day with no rated games. */
export function ratingLabel({ rating, change }: ChessKind): string | null {
  if (rating == null) return null
  return change == null ? String(rating) : `${rating} (${signed(change)})`
}

export const gamesLabel = (n: number, kind?: string): string =>
  `${formatNumber(n)} ${kind ?? 'chess'} ${n === 1 ? 'game' : 'games'}`

/** "5214W 8902L 2446D" — from any shape that carries a record. */
export const recordLabel = ({ wins, losses, draws }: { wins: number; losses: number; draws: number }): string =>
  `${wins}W ${losses}L ${draws}D`

/** A whole day on one line: "12 blitz games · 1155 (+12)". */
export function chessSummary({ kinds }: ChessDay): string {
  if (kinds.length === 1) {
    const rating = ratingLabel(kinds[0])
    return gamesLabel(kinds[0].games, kinds[0].kind) + (rating ? ` · ${rating}` : '')
  }
  const total = kinds.reduce((n, k) => n + k.games, 0)
  const ratings = kinds.flatMap((k) => {
    const rating = ratingLabel(k)
    return rating ? [`${k.kind} ${rating}`] : []
  })
  return gamesLabel(total) + (ratings.length ? ` · ${ratings.join(', ')}` : '')
}

// ---- /chess: the stats bundle and the game log ----------------------------
// Mirrors worker-chess/src/store.ts by hand, like the day rollup above.

export interface ChessKindStat {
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

export interface ChessOpening {
  opening: string
  ecoCode: string | null
  games: number
  wins: number
  losses: number
  draws: number
}

export interface ChessMove {
  /** SAN, e.g. "Qxe5+". */
  move: string
  games: number
}

export interface ChessTermination {
  result: 'win' | 'loss' | 'draw'
  /** The normalized code from the PGN's Termination tag. */
  termination: string
  games: number
}

export interface ChessStreaks {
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
  kinds: ChessKindStat[]
  /** The most-played openings. */
  openings: ChessOpening[]
  winningMoves: ChessMove[]
  losingMoves: ChessMove[]
  terminations: ChessTermination[]
  streaks: ChessStreaks
}

export interface ChessGame {
  id: string
  /** Unix seconds. */
  time: number
  /** YYYY-MM-DD, America/Chicago. */
  day: string
  kind: string
  rated: boolean
  result: 'win' | 'loss' | 'draw'
  /** Mine, after the game. */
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

export interface ChessGamePage {
  games: ChessGame[]
  /** Pass back as ?before=. Null means the history is done. */
  nextCursor: string | null
}

export const fetchChessStats = (signal?: AbortSignal) => get<ChessStats>('/stats', signal)

export const fetchChessGames = (signal?: AbortSignal) => get<ChessGamePage>('/games', signal)

export const fetchOlderChessGames = (cursor: string, signal?: AbortSignal) =>
  get<ChessGamePage>(`/games?before=${encodeURIComponent(cursor)}`, signal)

/** "1h 42m", "12m 30s", "48s" — the game log's lengths. */
export function durationLabel(seconds: number): string {
  const s = Math.max(0, Math.round(seconds))
  const h = Math.floor(s / 3600)
  const m = Math.floor((s % 3600) / 60)
  if (h > 0) return `${h}h ${m}m`
  if (m > 0) return `${m}m ${s % 60}s`
  return `${s}s`
}

export const winRate = (wins: number, games: number): number | null =>
  games > 0 ? Math.round((wins / games) * 100) : null

const TERMINATION_LABELS: Record<string, string> = {
  checkmate: 'checkmate',
  resignation: 'resignation',
  timeout: 'flagged on time',
  abandoned: 'game abandoned',
  agreed: 'agreement',
  stalemate: 'stalemate',
  repetition: 'threefold repetition',
  insufficient: 'insufficient material',
  '50move': '50-move rule',
  timevsinsufficient: 'timeout vs. insufficient material',
}

/** "checkmate", or the raw code when the tag held something unknown. */
export const terminationLabel = (termination: string | null): string | null =>
  termination ? (TERMINATION_LABELS[termination] ?? termination) : null
