// Chess.com game → stored row. No Workers APIs here: the backfill script
// (scripts/chess-backfill.mjs) and the tests import this file too.
//
// The monthly archives carry no moves, opening name, or termination of their
// own: everything but the two sides and the rating lives in the PGN, so the
// parsers below are where the stats page's data actually comes from.

/** The fields read from an entry in a monthly archive. */
export interface ArchiveGame {
  uuid: string
  pgn?: string
  end_time: number
  rated: boolean
  /** bullet | blitz | rapid | daily */
  time_class: string
  /** 'chess', or a variant such as 'chess960'. */
  rules: string
  white: ArchiveSide
  black: ArchiveSide
  /** e.g. "https://www.chess.com/openings/Kings-Gambit-2...d6" — the human name, when any. */
  eco?: string
  tournament?: string
}

interface ArchiveSide {
  username: string
  rating: number
  result: string
}

/** How a game ended, normalized from the PGN's Termination tag. */
export type Termination =
  | 'checkmate'
  | 'resignation'
  | 'timeout'
  | 'abandoned'
  | 'agreed'
  | 'stalemate'
  | 'repetition'
  | 'insufficient'
  | '50move'
  | 'timevsinsufficient'

export interface GameRow {
  id: string
  endTime: number
  day: string
  kind: string
  rated: boolean
  result: 'win' | 'loss' | 'draw'
  /** Mine, after the game. */
  rating: number
  /** Theirs, after the game, for the log's "vs them (1189)". */
  opponent: string
  opponentRating: number
  /** Seconds the game took, from the PGN's clocks; null without both. */
  duration: number | null
  /** "King's Gambit, 2...d6" from the eco URL; null when Chess.com gives none. */
  opening: string | null
  /** "C30". */
  ecoCode: string | null
  termination: Termination | null
  /** The last move I played, in SAN. */
  lastMove: string | null
  /** The whole game, in SAN, space-separated. */
  moves: string | null
  /** The tournament name, when the game was played in one. */
  tournament: string | null
}

// Every other non-'win' code (checkmated, resigned, timeout, abandoned, the
// variant losses) is a loss.
const DRAWS = new Set([
  'agreed',
  'repetition',
  'stalemate',
  'insufficient',
  '50move',
  'timevsinsufficient',
])

// en-CA formats as YYYY-MM-DD. A named zone, so daylight saving is handled.
const central = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
})

export const dayOf = (unixSeconds: number): string => central.format(new Date(unixSeconds * 1000))

/** The archive months (YYYY/MM, UTC) a sync should look at: last month and this one. */
export function recentMonths(now: Date): [previous: string, current: string] {
  const month = (offset: number) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1))
    return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`
  }
  return [month(-1), month(0)]
}

/** The SAN moves in a PGN's body, in order. Tolerates the annotations
 *  ({[%clk …]}), NAGs ($1), and the trailing result marker. */
export function parseMoves(pgn: string): string[] {
  const bodyStart = pgn.indexOf('\n\n')
  if (bodyStart === -1) return []
  const body = pgn.slice(bodyStart + 2)
  if (!body) return []
  const out: string[] = []
  for (const token of body.replace(/\{[^{}]*\}/g, ' ').replace(/\$\d+/g, ' ').split(/\s+/)) {
    if (!token || /^\d+\.{1,3}$/.test(token)) continue
    if (token === '1-0' || token === '0-1' || token === '1/2-1/2' || token === '*') break
    out.push(token)
  }
  return out
}

/** The last move `isWhite`'s side played. When the game ended on the
 *  opponent's clock, that is the penultimate move overall. */
export function myLastMove(moves: string[], isWhite: boolean): string | null {
  const parity = isWhite ? 0 : 1
  const last = moves.length - 1
  if (last < 0 || last % 2 !== parity) return moves.length > 1 ? moves[last - 1] : null
  return moves[last]
}

/** Seconds between the PGN's start and end stamps, or null without both. */
export function pgnDuration(pgn: string): number | null {
  const start = pgnStamp(pgn, 'UTCDate', 'UTCTime')
  const end = pgnStamp(pgn, 'EndDate', 'EndTime')
  if (start == null || end == null) return null
  return end >= start ? end - start : null
}

function pgnStamp(pgn: string, dateTag: string, timeTag: string): number | null {
  const date = pgn.match(new RegExp(`\\[${dateTag} "([^"]*)"\\]`))?.[1]
  const time = pgn.match(new RegExp(`\\[${timeTag} "([^"]*)"\\]`))?.[1]
  if (!date || !time) return null
  const ms = Date.parse(`${date.replace(/\./g, '-')}T${time}Z`)
  return Number.isNaN(ms) ? null : Math.floor(ms / 1000)
}

/** The [ECO] code, e.g. "C30". */
export function parseEcoCode(pgn: string): string | null {
  return pgn.match(/\[ECO "([^"]*)"\]/)?.[1] ?? null
}

/** "Kings-Gambit-2...d6" (the tail of the eco URL) → "Kings Gambit, 2...d6". */
export function openingName(ecoUrl: string | undefined): string | null {
  const slug = ecoUrl?.replace(/^https:\/\/www\.chess\.com\/openings\/?/, '')
  if (!slug) return null
  // The slug is "{name}-{moves}", and the move clause starts at the first
  // digit-dot ("2...d6", "1.e4") — after that the dots are part of the moves.
  const split = slug.match(/^(.*?)-(\d+(?:\.\.\.|\.).*)$/)
  const name = (split ? split[1] : slug).replace(/-/g, ' ')
  return split ? `${name}, ${split[2]}` : name
}

/**
 * The PGN's Termination tag, normalized. It names the winner ("X won by
 * checkmate", "X won on time", "X won - game abandoned") or a draw
 * ("Game drawn by stalemate"), independent of which side that was.
 */
export function parseTermination(pgn: string): Termination | null {
  const value = pgn.match(/\[Termination "([^"]*)"\]/)?.[1]
  if (!value) return null
  if (value.includes('won by checkmate')) return 'checkmate'
  if (value.includes('won by resignation')) return 'resignation'
  if (value.includes('won on time')) return 'timeout'
  if (value.includes('won - game abandoned')) return 'abandoned'
  const drawn = value.match(/Game drawn by ([^"]*)/)?.[1]
  switch (drawn) {
    case 'agreement':
      return 'agreed'
    case 'stalemate':
      return 'stalemate'
    case 'repetition':
      return 'repetition'
    case 'insufficient material':
      return 'insufficient'
    case '50-move rule':
      return '50move'
    case 'timeout vs insufficient material':
      return 'timevsinsufficient'
    default:
      return null
  }
}

/** Null when `username` played neither side. */
export function toRow(game: ArchiveGame, username: string): GameRow | null {
  const me = username.toLowerCase()
  const isWhite = game.white.username.toLowerCase() === me
  const side = isWhite ? game.white : game.black.username.toLowerCase() === me ? game.black : null
  if (!side) return null
  const other = isWhite ? game.black : game.white
  const pgn = game.pgn ?? ''
  const moves = pgn ? parseMoves(pgn) : []
  return {
    id: game.uuid,
    endTime: game.end_time,
    day: dayOf(game.end_time),
    // A variant has its own rating pool, so it can't share the time class's.
    kind: game.rules === 'chess' ? game.time_class : game.rules,
    rated: game.rated,
    result: side.result === 'win' ? 'win' : DRAWS.has(side.result) ? 'draw' : 'loss',
    rating: side.rating,
    opponent: other.username,
    opponentRating: other.rating,
    duration: pgn ? pgnDuration(pgn) : null,
    opening: openingName(game.eco),
    ecoCode: pgn ? parseEcoCode(pgn) : null,
    termination: pgn ? parseTermination(pgn) : null,
    lastMove: moves.length ? myLastMove(moves, isWhite) : null,
    moves: moves.length ? moves.join(' ') : null,
    tournament: game.tournament ?? null,
  }
}
