import { describe, expect, it } from 'vitest'
import { chessSummary, type ChessKind } from '../src/lib/chess'
import { dayOf, recentMonths, toRow, type ArchiveGame } from '../worker-chess/src/games'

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
