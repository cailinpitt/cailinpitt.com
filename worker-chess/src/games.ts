// Chess.com game → stored row. No Workers APIs here: the backfill script
// (scripts/chess-backfill.mjs) and the tests import this file too.

/** The fields read from an entry in a monthly archive. */
export interface ArchiveGame {
  uuid: string
  end_time: number
  rated: boolean
  /** bullet | blitz | rapid | daily */
  time_class: string
  /** 'chess', or a variant such as 'chess960'. */
  rules: string
  white: ArchiveSide
  black: ArchiveSide
}

interface ArchiveSide {
  username: string
  rating: number
  result: string
}

export interface GameRow {
  id: string
  endTime: number
  day: string
  kind: string
  rated: boolean
  result: 'win' | 'loss' | 'draw'
  rating: number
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

/** Null when `username` played neither side. */
export function toRow(game: ArchiveGame, username: string): GameRow | null {
  const me = username.toLowerCase()
  const side = [game.white, game.black].find((s) => s.username.toLowerCase() === me)
  if (!side) return null
  return {
    id: game.uuid,
    endTime: game.end_time,
    day: dayOf(game.end_time),
    // A variant has its own rating pool, so it can't share the time class's.
    kind: game.rules === 'chess' ? game.time_class : game.rules,
    rated: game.rated,
    result: side.result === 'win' ? 'win' : DRAWS.has(side.result) ? 'draw' : 'loss',
    rating: side.rating,
  }
}

/** The archive months (YYYY/MM, UTC) a sync should look at: last month and this one. */
export function recentMonths(now: Date): [previous: string, current: string] {
  const month = (offset: number) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + offset, 1))
    return `${d.getUTCFullYear()}/${String(d.getUTCMonth() + 1).padStart(2, '0')}`
  }
  return [month(-1), month(0)]
}
