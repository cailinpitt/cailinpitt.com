import { describe, expect, it } from 'vitest'
import { chessSummary, type ChessKind } from '../src/lib/chess'
import {
  dayOf,
  myLastMove,
  openingName,
  parseEcoCode,
  parseMoves,
  parseTermination,
  pgnDuration,
  recentMonths,
  toRow,
  type ArchiveGame,
} from '../worker-chess/src/games'
import { decodeCursor, dailyHistory, encodeCursor, streaksOf } from '../worker-chess/src/store'

const game = (over: Partial<ArchiveGame> = {}): ArchiveGame => ({
  uuid: 'a',
  end_time: Date.UTC(2026, 6, 1, 4, 30) / 1000,
  rated: true,
  time_class: 'blitz',
  rules: 'chess',
  white: { username: 'Me', rating: 1200, result: 'win' },
  black: { username: 'them', rating: 1100, result: 'resigned' },
  ...over,
})

// A real Chess.com PGN, in the archive's uniform shape: one move per line pair,
// {%clk} comments, the result marker at the end.
const PGN_WIN = `[Event "Casual Game of chess"]
[Site "https://www.chess.com/"]
[Date "2026.12.18"]
[White "Me"]
[Black "them"]
[Result "1-0"]
[UTCDate "2026.12.18"]
[UTCTime "03:14:07"]
[EndDate "2026.12.18"]
[EndTime "03:19:42"]
[WhiteElo "1200"]
[BlackElo "1100"]
[TimeControl "03:00+2"]
[ECO "C30"]
[Termination "Me won by checkmate"]

1. e4 {[%clk 0:02:58.7]} e5 {[%clk 0:02:59.9]}
2. Nf3 {[%clk 0:02:51.2]} Nc6 {[%clk 0:02:56.4]}
3. Bc4 {[%clk 0:02:44.8]} Bc5 {[%clk 0:02:50.1]}
4. c3 {[%clk 0:02:38.3]} Nf6 {[%clk 0:02:44.0]}
5. d4 {[%clk 0:02:31.9]} exd4 {[%clk 0:02:37.7]}
6. cxd4 {[%clk 0:02:25.5]} Bb4+ {[%clk 0:02:31.5]}
7. Nc3 {[%clk 0:02:19.2]} Qe7 {[%clk 0:02:25.3]}
8. O-O {[%clk 0:02:12.8]} d6 {[%clk 0:02:19.1]}
9. Bg5 {[%clk 0:02:06.6]} Bxc3 {[%clk 0:02:13.0]}
10. Qd3 {[%clk 0:02:00.4]} Bxd4 {[%clk 0:02:07.0]}
11. Nxd4 {[%clk 0:01:54.2]} Qe6 {[%clk 0:02:01.0]}
12. Bxf6 {[%clk 0:01:48.0]} gxf6 {[%clk 0:01:55.0]}
13. Nf5 {[%clk 0:01:41.9]} O-O {[%clk 0:01:49.0]}
14. Qh3 {[%clk 0:01:35.9]} Kh8 {[%clk 0:01:43.0]}
15. Qg3 {[%clk 0:01:29.8]} Ne5 {[%clk 0:01:37.0]}
16. Qg6 {[%clk 0:01:23.8]} 1-0`

const withTermination = (tag: string) => PGN_WIN.replace(/^\[Termination "[^"]*"\]/m, `[Termination "${tag}"]`)

describe('toRow', () => {
  it('reads my side, whatever the case of the username', () => {
    expect(toRow(game(), 'me')).toMatchObject({ result: 'win', rating: 1200, kind: 'blitz' })
    expect(toRow(game(), 'them')).toMatchObject({ result: 'loss', rating: 1100 })
    expect(toRow(game(), 'nobody')).toBeNull()
  })

  it('counts the draw codes as draws', () => {
    const drawn = game({ white: { username: 'me', rating: 1200, result: 'timevsinsufficient' } })
    expect(toRow(drawn, 'me')?.result).toBe('draw')
  })

  it('keeps a variant out of the time class rating', () => {
    expect(toRow(game({ rules: 'chess960' }), 'me')?.kind).toBe('chess960')
  })

  it('fills the per-game detail from the PGN and the eco URL', () => {
    const asWhite = toRow(game({ pgn: PGN_WIN, eco: 'https://www.chess.com/openings/Kings-Gambit-2...d6' }), 'me')
    expect(asWhite).toMatchObject({
      opponent: 'them',
      opponentRating: 1100,
      duration: 335,
      opening: 'Kings Gambit, 2...d6',
      ecoCode: 'C30',
      termination: 'checkmate',
      lastMove: 'Qg6',
    })
    expect(asWhite?.moves?.split(' ')).toHaveLength(31)
    expect(asWhite?.moves?.endsWith('Qg6')).toBe(true)

    // As Black, my last move is the penultimate one overall.
    expect(toRow(game({ pgn: PGN_WIN }), 'them')?.lastMove).toBe('Ne5')
  })

  it('tolerates a game with no PGN at all', () => {
    expect(toRow(game(), 'me')).toMatchObject({
      opponent: 'them',
      duration: null,
      opening: null,
      ecoCode: null,
      termination: null,
      lastMove: null,
      moves: null,
    })
  })
})

describe('parseMoves', () => {
  it('keeps one token per move, dropping comments, NAGs, and the result', () => {
    const moves = parseMoves(PGN_WIN)
    expect(moves).toEqual([
      'e4', 'e5', 'Nf3', 'Nc6', 'Bc4', 'Bc5', 'c3', 'Nf6', 'd4', 'exd4', 'cxd4', 'Bb4+', 'Nc3', 'Qe7',
      'O-O', 'd6', 'Bg5', 'Bxc3', 'Qd3', 'Bxd4', 'Nxd4', 'Qe6', 'Bxf6', 'gxf6', 'Nf5', 'O-O', 'Qh3',
      'Kh8', 'Qg3', 'Ne5', 'Qg6',
    ])
  })

  it('keeps promotions and castling as single tokens', () => {
    const pgn = `${PGN_WIN.replace(/^1\. e4.*$/m, '1. e4 $1 e8=Q O-O gxf6 1-0')}
`
    expect(parseMoves(pgn)).toEqual(['e4', 'e8=Q', 'O-O', 'gxf6'])
  })

  it('returns nothing for a header-only PGN', () => {
    expect(parseMoves('[Event "x"]\n[Result "1-0"]')).toEqual([])
  })
})

describe('myLastMove', () => {
  const moves = parseMoves(PGN_WIN)
  it('is the last move when it was mine', () => {
    expect(myLastMove(moves, true)).toBe('Qg6')
  })
  it('is the penultimate move when the opponent moved last', () => {
    expect(myLastMove(moves, false)).toBe('Ne5')
  })
})

describe('pgnDuration', () => {
  it('is the seconds between the start and end stamps', () => {
    expect(pgnDuration(PGN_WIN)).toBe(335)
  })
  it('is null without a complete pair', () => {
    expect(pgnDuration(PGN_WIN.replace(/\[EndDate "[^"]*"\]\n/, ''))).toBeNull()
  })
  it('is null when the clocks run backwards', () => {
    expect(pgnDuration(PGN_WIN.replace('[UTCTime "03:14:07"]', '[UTCTime "03:30:00"]'))).toBeNull()
  })
})

describe('parseEcoCode', () => {
  it('reads the [ECO] tag', () => {
    expect(parseEcoCode(PGN_WIN)).toBe('C30')
    expect(parseEcoCode('[Event "x"]')).toBeNull()
  })
})

describe('openingName', () => {
  it('turns the eco slug into a name with a clause', () => {
    expect(openingName('https://www.chess.com/openings/Kings-Gambit-2...d6')).toBe('Kings Gambit, 2...d6')
    expect(openingName('https://www.chess.com/openings/Caro-Kann-Defense')).toBe('Caro Kann Defense')
  })
  it('is null when Chess.com gives no URL', () => {
    expect(openingName(undefined)).toBeNull()
  })
})

describe('parseTermination', () => {
  it('normalizes the win reasons', () => {
    expect(parseTermination(PGN_WIN)).toBe('checkmate')
    expect(parseTermination(withTermination('them won by resignation'))).toBe('resignation')
    expect(parseTermination(withTermination('Me won on time'))).toBe('timeout')
    expect(parseTermination(withTermination('them won - game abandoned'))).toBe('abandoned')
  })
  it('normalizes the draw reasons', () => {
    expect(parseTermination(withTermination('Game drawn by agreement'))).toBe('agreed')
    expect(parseTermination(withTermination('Game drawn by stalemate'))).toBe('stalemate')
    expect(parseTermination(withTermination('Game drawn by repetition'))).toBe('repetition')
    expect(parseTermination(withTermination('Game drawn by insufficient material'))).toBe('insufficient')
    expect(parseTermination(withTermination('Game drawn by 50-move rule'))).toBe('50move')
    expect(parseTermination(withTermination('Game drawn by timeout vs insufficient material'))).toBe(
      'timevsinsufficient',
    )
  })
  it('is null without the tag', () => {
    expect(parseTermination('[Event "x"]')).toBeNull()
  })
})

describe('dayOf', () => {
  it('is the US Central date, in summer and winter', () => {
    expect(dayOf(Date.UTC(2026, 6, 1, 4, 30) / 1000)).toBe('2026-06-30')
    expect(dayOf(Date.UTC(2026, 0, 1, 5, 30) / 1000)).toBe('2025-12-31')
    expect(dayOf(Date.UTC(2026, 0, 1, 6, 30) / 1000)).toBe('2026-01-01')
  })
})

describe('recentMonths', () => {
  it('rolls back across a year', () => {
    expect(recentMonths(new Date(Date.UTC(2027, 0, 15)))).toEqual(['2026/12', '2027/01'])
  })
})

describe('streaksOf', () => {
  it('finds the longest runs and the current one', () => {
    expect(streaksOf(['win', 'win', 'loss', 'loss', 'loss', 'win'])).toEqual({
      longestWins: 2,
      longestLosses: 3,
      current: { result: 'win', length: 1 },
    })
  })
  it('has no current streak on an empty log or a final draw', () => {
    expect(streaksOf([])).toEqual({ longestWins: 0, longestLosses: 0, current: null })
    expect(streaksOf(['loss', 'loss', 'draw'])).toEqual({
      longestWins: 0,
      longestLosses: 2,
      current: null,
    })
  })
})

describe('dailyHistory', () => {
  it('keeps the last rating per UTC day, in order', () => {
    expect(
      dailyHistory([
        { time: 86_400 * 10 + 100, rating: 1000 },
        { time: 86_400 * 10 + 200, rating: 1010 },
        { time: 86_400 * 11 + 50, rating: 1020 },
      ]),
    ).toEqual([
      { time: 86_400 * 10 + 200, rating: 1010 },
      { time: 86_400 * 11 + 50, rating: 1020 },
    ])
  })
  it('thins long series while keeping the newest point', () => {
    const points = Array.from({ length: 100 }, (_, i) => ({ time: 86_400 * (i + 1), rating: 1000 + i }))
    const thinned = dailyHistory(points, 50)
    expect(thinned.length).toBeLessThanOrEqual(50)
    expect(thinned[thinned.length - 1]).toEqual(points[99])
  })
})

describe('game log cursors', () => {
  const id = '0e8a1b2c-3d4e-5f60-7a8b-9c0d1e2f3a4b'
  it('round-trips "end_time:uuid"', () => {
    expect(decodeCursor(encodeCursor(1_766_000_000, id))).toEqual({ time: 1_766_000_000, id })
  })
  it('rejects anything else', () => {
    expect(decodeCursor('garbage')).toBeNull()
    expect(decodeCursor('123:not-a-uuid')).toBeNull()
    expect(decodeCursor('1.5:0e8a1b2c-3d4e-5f60-7a8b-9c0d1e2f3a4b')).toBeNull()
  })
})

describe('chessSummary', () => {
  const kind = (over: Partial<ChessKind>): ChessKind => ({
    kind: 'blitz',
    games: 1,
    wins: 1,
    losses: 0,
    draws: 0,
    rating: 1155,
    change: 12,
    ...over,
  })

  it('names the time class when there is only one', () => {
    expect(chessSummary({ date: 'x', kinds: [kind({})] })).toBe('1 blitz game · 1155 (+12)')
  })

  it('totals a mixed day and skips unrated ratings', () => {
    const kinds = [kind({ games: 3 }), kind({ kind: 'rapid', games: 2, rating: null, change: null })]
    expect(chessSummary({ date: 'x', kinds })).toBe('5 chess games · blitz 1155 (+12)')
  })
})
