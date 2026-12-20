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

export const recordLabel = ({ wins, losses, draws }: ChessKind): string =>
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
