import { useCallback, useEffect, useRef, useState } from 'react'
import { Seo } from '../components/Seo'
import { StatTile } from '../components/ListeningBits'
import { pageSchema } from '../lib/structuredData'
import { formatNumber, formatDayStamp } from '../lib/datetime'
import { recordLabel } from '../lib/chess'
import {
  durationLabel,
  fetchChessGames,
  fetchChessStats,
  fetchOlderChessGames,
  terminationLabel,
  winRate,
  type ChessGame,
  type ChessStats,
} from '../lib/chess'

export function Component() {
  const [stats, setStats] = useState<ChessStats | null>(null)
  const [error, setError] = useState(false)

  // The cron syncs hourly, so one fetch is enough; the log pages load more.
  useEffect(() => {
    const controller = new AbortController()
    fetchChessStats(controller.signal)
      .then(setStats)
      .catch((err) => {
        if (err?.name !== 'AbortError') setError(true)
      })
    return () => controller.abort()
  }, [])

  return (
    <div className="chess">
      <Seo
        title="Chess"
        description="Every chess game Cailin Pitt has played on Chess.com, and what it all adds up to."
        path="/chess"
        jsonLd={pageSchema({
          path: '/chess',
          title: 'Chess',
          description: 'Every chess game Cailin Pitt has played on Chess.com, and what it all adds up to.',
          type: 'CollectionPage',
        })}
      />

      <h1>Chess</h1>
      <p className="chess-lede">
        Every game I&apos;ve played on{' '}
        <a href="https://www.chess.com/player/ticketmasterceo" target="_blank" rel="noopener noreferrer">
          Chess.com
        </a>
        , pulled from the public archives and rolled up. I&apos;m not good at chess; this page is the
        evidence, with the sample size to prove it.
      </p>

      {error && !stats ? (
        <p className="chess-error">Could not load the chess data right now. Try again later.</p>
      ) : !stats ? (
        <ChessSkeleton />
      ) : stats.games === 0 ? (
        <p className="chess-empty">No games stored yet — the sync runs hourly.</p>
      ) : (
        <>
          <section className="chess-record" aria-labelledby="chess-record-heading">
            <h2 id="chess-record-heading" className="visually-hidden">
              The record
            </h2>
            <p className="chess-record-line">
              <strong>{recordLabel(stats)}</strong>
              <span className="chess-record-sub">
                over {formatNumber(stats.games)} games
                {stats.first != null ? ` since ${formatDayStamp(new Date(stats.first * 1000).toISOString())}` : ''}
              </span>
            </p>
            <p className="chess-streaks">
              <span>
                best run {stats.streaks.longestWins} wins
              </span>
              <span>
                worst run {stats.streaks.longestLosses} losses
              </span>
              {stats.streaks.current && (
                <span>
                  currently on a {stats.streaks.current.length}-
                  {stats.streaks.current.result === 'win' ? 'win' : 'loss'} streak
                </span>
              )}
            </p>
          </section>

          <section className="chess-tiles" aria-labelledby="chess-tiles-heading">
            <h2 id="chess-tiles-heading" className="visually-hidden">
              Totals
            </h2>
            <dl className="stat-tiles">
              <StatTile label="Win rate" value={`${winRate(stats.wins, stats.games) ?? 0}%`} />
              <StatTile label="Games played" value={stats.games} />
              <StatTile
                label="Average game"
                value={stats.duration ? durationLabel(stats.duration.average) : '—'}
              />
              <StatTile label="Longest win streak" value={stats.streaks.longestWins} />
            </dl>
          </section>

          <section className="chess-kinds" aria-labelledby="chess-kinds-heading">
            <h2 id="chess-kinds-heading" className="eyebrow">
              ♟ By time class
            </h2>
            <table className="chess-table">
              <thead>
                <tr>
                  <th scope="col">Time class</th>
                  <th scope="col">Games</th>
                  <th scope="col">Record</th>
                  <th scope="col">Now</th>
                  <th scope="col">Peak</th>
                  <th scope="col" className="visually-hidden">
                    Rating over time
                  </th>
                </tr>
              </thead>
              <tbody>
                {stats.kinds.map((kind) => (
                  <tr key={kind.kind}>
                    <th scope="row">{kind.kind}</th>
                    <td>{formatNumber(kind.games)}</td>
                    <td>{recordLabel(kind)}</td>
                    <td>{kind.rating != null ? formatNumber(kind.rating) : '—'}</td>
                    <td>{kind.peak != null ? formatNumber(kind.peak) : '—'}</td>
                    <td className="chess-spark-cell">
                      <Spark points={kind.history} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>

          {stats.openings.length > 0 && (
            <section className="chess-openings" aria-labelledby="chess-openings-heading">
              <h2 id="chess-openings-heading" className="eyebrow">
                Where the games go
              </h2>
              <p className="chess-note">The openings I reach for most, and how they turn out.</p>
              <table className="chess-table">
                <thead>
                  <tr>
                    <th scope="col">Opening</th>
                    <th scope="col">Games</th>
                    <th scope="col">Record</th>
                    <th scope="col">Win rate</th>
                  </tr>
                </thead>
                <tbody>
                  {stats.openings.map((opening) => (
                    <tr key={opening.opening}>
                      <th scope="row">
                        {opening.opening}
                        {opening.ecoCode && <span className="chess-eco">{opening.ecoCode}</span>}
                      </th>
                      <td>{formatNumber(opening.games)}</td>
                      <td>{recordLabel(opening)}</td>
                      <td>{winRate(opening.wins, opening.games) ?? 0}%</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </section>
          )}

          {stats.terminations.length > 0 && (
            <section className="chess-ends" aria-labelledby="chess-ends-heading">
              <h2 id="chess-ends-heading" className="eyebrow">
                How games end
              </h2>
              <div className="chess-ends-cols">
                {(['win', 'loss', 'draw'] as const).map((result) => (
                  <div key={result}>
                    <h3 className="chess-ends-title">
                      {result === 'win' ? 'How I win' : result === 'loss' ? 'How I lose' : 'Draws'}
                    </h3>
                    <ul className="chess-ends-list">
                      {stats.terminations
                        .filter((t) => t.result === result)
                        .map((t) => (
                          <li key={t.termination}>
                            <span className="chess-ends-label">{terminationLabel(t.termination)}</span>
                            <span className="chess-ends-count">{formatNumber(t.games)}</span>
                          </li>
                        ))}
                    </ul>
                  </div>
                ))}
              </div>
            </section>
          )}

          {(stats.winningMoves.length > 0 || stats.losingMoves.length > 0) && (
            <section className="chess-moves" aria-labelledby="chess-moves-heading">
              <h2 id="chess-moves-heading" className="eyebrow">
                The last move
              </h2>
              <div className="chess-ends-cols">
                <div>
                  <h3 className="chess-ends-title">Most often the move I win on</h3>
                  <MoveChips moves={stats.winningMoves} />
                </div>
                <div>
                  <h3 className="chess-ends-title">Most often the move I die on</h3>
                  <MoveChips moves={stats.losingMoves} />
                </div>
              </div>
            </section>
          )}

          <GameLog total={stats.games} />
        </>
      )}
    </div>
  )
}

/** One point per day of play, as a flat polyline — the rating's shape, not its scale. */
function Spark({ points }: { points: { time: number; rating: number }[] }) {
  const width = 140
  const height = 28
  if (points.length < 2) return null
  const min = Math.min(...points.map((p) => p.rating))
  const max = Math.max(...points.map((p) => p.rating))
  const span = max - min || 1
  const t0 = points[0].time
  const t1 = points[points.length - 1].time
  const tspan = t1 - t0 || 1
  const coords = points
    .map((p) => {
      const x = ((p.time - t0) / tspan) * (width - 4) + 2
      const y = height - 3 - ((p.rating - min) / span) * (height - 6)
      return `${x.toFixed(1)},${y.toFixed(1)}`
    })
    .join(' ')
  return (
    <svg className="chess-spark" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <polyline points={coords} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  )
}

function MoveChips({ moves }: { moves: { move: string; games: number }[] }) {
  if (!moves.length) return <p className="chess-note">None, or no moves were stored.</p>
  return (
    <ul className="chess-chips">
      {moves.map((m) => (
        <li key={m.move}>
          <code>{m.move}</code>
          <span>{formatNumber(m.games)}×</span>
        </li>
      ))}
    </ul>
  )
}

const dayFmt = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

const gameLink = (id: string) => `https://www.chess.com/game/live/${id}`
const playerLink = (username: string) => `https://www.chess.com/player/${encodeURIComponent(username)}`

function GameLog({ total }: { total: number }) {
  const [games, setGames] = useState<ChessGame[] | null>(null)
  const [cursor, setCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    controllerRef.current = controller
    fetchChessGames(controller.signal)
      .then((page) => {
        setGames(page.games)
        setCursor(page.nextCursor)
      })
      .catch(() => setGames([]))
    return () => controller.abort()
  }, [])

  useEffect(() => () => controllerRef.current?.abort(), [])

  const loadMore = useCallback(async () => {
    if (cursor == null || loading) return
    setLoading(true)
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    try {
      const page = await fetchOlderChessGames(cursor, controller.signal)
      setGames((prev) => {
        // The cursor is exclusive, but dedupe anyway — a game added between two
        // requests could otherwise land on both pages.
        const seen = new Set((prev ?? []).map((g) => g.id))
        return [...(prev ?? []), ...page.games.filter((g) => !seen.has(g.id))]
      })
      setCursor(page.nextCursor)
    } catch {
      // Stop offering the button rather than looping on a broken endpoint.
      setCursor(null)
    } finally {
      setLoading(false)
    }
  }, [cursor, loading])

  const empty = games != null && games.length === 0

  return (
    <section className="chess-log" aria-labelledby="chess-log-heading">
      <h2 id="chess-log-heading" className="eyebrow">
        The log
      </h2>
      <p className="chess-note">Newest first; each game links to its replay on Chess.com.</p>
      {empty && <p className="chess-empty">No games in the log yet.</p>}
      {games && games.length > 0 && (
        <ol className="chess-games">
          {games.map((game) => (
            <li key={game.id}>
              <div className="chess-game">
                <a className="chess-game-result" href={gameLink(game.id)} title="Watch the game on Chess.com">
                  <span className={`chess-badge is-${game.result}`}>
                    {game.result === 'win' ? 'W' : game.result === 'loss' ? 'L' : 'D'}
                  </span>
                  <span className="chess-game-when">
                    {dayFmt.format(new Date(`${game.day}T12:00:00Z`))}
                  </span>
                  <span className="chess-game-kind">{game.kind}</span>
                </a>
                <div className="chess-game-mid">
                  {game.opponent && (
                    <a href={playerLink(game.opponent)} target="_blank" rel="noopener noreferrer">
                      {game.opponent}
                      {game.opponentRating != null ? ` (${formatNumber(game.opponentRating)})` : ''}
                    </a>
                  )}
                  {game.opening && <span className="chess-game-opening">{game.opening}</span>}
                  {game.tournament && <span className="chess-game-tournament">{game.tournament}</span>}
                  {terminationLabel(game.termination) && (
                    <span className="chess-game-end">{terminationLabel(game.termination)}</span>
                  )}
                </div>
                <div className="chess-game-right">
                  <span className="chess-game-rating">
                    {formatNumber(game.rating)}
                    {game.change != null && game.change !== 0 && (
                      <span className={game.change > 0 ? 'is-up' : 'is-down'}>
                        {game.change > 0 ? ` +${game.change}` : ` ${game.change}`}
                      </span>
                    )}
                  </span>
                  {game.duration != null && <span className="chess-game-duration">{durationLabel(game.duration)}</span>}
                </div>
              </div>
            </li>
          ))}
        </ol>
      )}
      {games && games.length > 0 && cursor != null && (
        <>
          <p className="load-progress">
            Showing {formatNumber(games.length)} of {formatNumber(total)}
          </p>
          <button className="load-more" onClick={loadMore} disabled={loading}>
            {loading ? 'Loading…' : 'Load older games'}
          </button>
        </>
      )}
    </section>
  )
}

function ChessSkeleton() {
  return (
    <div className="chess-skeleton" aria-hidden="true">
      <div className="sk-tiles">
        <div className="sk-tile" />
        <div className="sk-tile" />
        <div className="sk-tile" />
        <div className="sk-tile" />
      </div>
      <div className="sk-block" />
      <div className="sk-block" />
    </div>
  )
}
