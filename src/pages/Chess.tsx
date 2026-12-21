import { useEffect, useState } from 'react'
import { Seo } from '../components/Seo'
import { StatTile } from '../components/ListeningBits'
import { pageSchema } from '../lib/structuredData'
import { formatDayStamp, formatNumber } from '../lib/datetime'
import {
  durationLabel,
  fetchChessStats,
  recordLabel,
  terminationLabel,
  winRate,
  type ChessStats,
} from '../lib/chess'

const DESCRIPTION =
  'Chess games Cailin Pitt has played on Chess.com: the record, the openings, and how the games end.'

export function Component() {
  const [stats, setStats] = useState<ChessStats | null>(null)
  const [error, setError] = useState(false)

  // The cron syncs hourly, so one fetch is enough.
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
        description={DESCRIPTION}
        path="/chess"
        jsonLd={pageSchema({
          path: '/chess',
          title: 'Chess',
          description: DESCRIPTION,
          type: 'CollectionPage',
        })}
      />

      <h1>Chess</h1>
      <p>
        Games I&apos;ve played on{' '}
        <a href="https://www.chess.com" target="_blank" rel="noopener noreferrer">
          Chess.com
        </a>
        , from the public archive. The openings, last moves, and endings are read from the
        games&apos; PGNs.
      </p>

      {error && !stats ? (
        <p className="chess-error">Could not load the chess data right now. Try again later.</p>
      ) : !stats ? (
        <ChessSkeleton />
      ) : stats.games === 0 ? (
        <p className="chess-empty">No games stored yet — the sync runs hourly.</p>
      ) : (
        <>
          <section className="chess-record" aria-label="The record">
            <h2 className="chess-headline">
              <strong>{formatNumber(stats.games)}</strong> games ·{' '}
              <strong>{formatNumber(stats.wins)}</strong> wins,{' '}
              <strong>{formatNumber(stats.losses)}</strong> losses,{' '}
              <strong>{formatNumber(stats.draws)}</strong> draws
              {stats.first != null && (
                <span className="chess-headline-since">
                  {' '}
                  since {formatDayStamp(new Date(stats.first * 1000).toISOString())}
                </span>
              )}
            </h2>
          </section>

          <section className="chess-stats" aria-labelledby="chess-stats-heading">
            <h2 id="chess-stats-heading" className="visually-hidden">
              Totals
            </h2>
            <dl className="stat-tiles">
              <StatTile label="Win rate" value={`${winRate(stats.wins, stats.games) ?? 0}%`} />
              <StatTile
                label="Average game"
                value={stats.duration ? durationLabel(stats.duration.average) : '—'}
              />
              <StatTile label="Longest win streak" value={stats.streaks.longestWins} />
              <StatTile label="Longest loss streak" value={stats.streaks.longestLosses} />
            </dl>
          </section>

          <section className="chess-kinds" aria-labelledby="chess-kinds-heading">
            <h2 id="chess-kinds-heading" className="eyebrow">
              By time class
            </h2>
            <div className="chess-table-scroll">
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
            </div>
          </section>

          {stats.openings.length > 0 && (
            <section className="chess-openings" aria-labelledby="chess-openings-heading">
              <h2 id="chess-openings-heading" className="eyebrow">
                Openings
              </h2>
              <div className="chess-table-scroll">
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
              </div>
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
                      {result === 'win' ? 'Wins' : result === 'loss' ? 'Losses' : 'Draws'}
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
                  <h3 className="chess-ends-title">When I win</h3>
                  <MoveList moves={stats.winningMoves} />
                </div>
                <div>
                  <h3 className="chess-ends-title">When I lose</h3>
                  <MoveList moves={stats.losingMoves} />
                </div>
              </div>
            </section>
          )}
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
  // No width/height attributes: the viewBox plus `width: 100%` below lets the
  // spark shrink with its cell, so the table can't force a horizontal scroll.
  return (
    <svg className="chess-spark" viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <polyline points={coords} fill="none" stroke="currentColor" strokeWidth="1.5" />
    </svg>
  )
}

/** The most frequent last moves, as ruled rows like the endings above. */
function MoveList({ moves }: { moves: { move: string; games: number }[] }) {
  if (!moves.length) return <p className="chess-empty">None stored.</p>
  return (
    <ul className="chess-ends-list">
      {moves.map((m) => (
        <li key={m.move}>
          <span className="chess-ends-label">
            <code>{m.move}</code>
          </span>
          <span className="chess-ends-count">{formatNumber(m.games)}</span>
        </li>
      ))}
    </ul>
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
