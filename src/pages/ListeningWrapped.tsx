// A year, told as a story rather than a table. Reads the same year blob the
// period view does — no new endpoint — and everything is derived in
// src/lib/wrapped.ts, so this page itself is only layout.

import { useEffect, useState } from 'react'
import { Link, useParams } from 'react-router-dom'
import { Seo } from '../components/Seo'
import {
  buildCards,
  deriveTraits,
  MIN_SCROBBLES,
  type Card,
  type Trait,
  type WrappedContext,
} from '../lib/wrapped'
import { currentKey, withinArchive } from '../lib/periodKeys'
import { listeningYears } from '../lib/listeningYears'
import concerts from '../lib/concerts.json'
import { fetchPeriod, PeriodNotReady, type PeriodStats } from '../lib/listening'

type State =
  | { status: 'loading' }
  | { status: 'ready'; stats: PeriodStats }
  | { status: 'pending' }
  | { status: 'error' }

export function Component() {
  const params = useParams<{ year?: string }>()
  // No year in URL means this year; out-of-range falls back rather than
  // 404ing, since /listening/wrapped is the shareable address.
  const year =
    params.year && withinArchive('y', params.year) ? params.year : currentKey('y')

  const [state, setState] = useState<State>({ status: 'loading' })

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setState({ status: 'loading' })

    fetchPeriod('y', year, controller.signal)
      .then((stats) => {
        if (active) setState({ status: 'ready', stats })
      })
      .catch((err: Error) => {
        if (!active || err.name === 'AbortError') return
        setState({ status: err instanceof PeriodNotReady ? 'pending' : 'error' })
      })

    return () => {
      active = false
      controller.abort()
    }
  }, [year])

  return (
    <>
      <Seo
        title={`Listening · ${year} wrapped`}
        description={`Cailin Pitt's ${year} in music — top artists, tracks and genres, listening time, and the patterns behind them.`}
        path={`/listening/wrapped/${year}`}
        // The one /listening sub-page with its own card.
        card={{ kicker: 'Listening', meta: `${year} in review` }}
      />
      <section className="listening wrapped">
        <header className="wrapped-header">
          <p className="eyebrow">
            <Link to="/listening">Listening</Link>
          </p>
          <h1>
            <span className="wrapped-year">{year}</span>
            <span className="wrapped-sub">in music</span>
          </h1>
        </header>

        <WrappedYearNav year={year} />

        {state.status === 'loading' && <p className="muted-note">Putting it together…</p>}

        {state.status === 'pending' && (
          <p className="listening-error">
            {year} hasn't been built yet. Check back shortly.
          </p>
        )}

        {state.status === 'error' && (
          <p className="listening-error">Could not load {year} right now.</p>
        )}

        {state.status === 'ready' && <WrappedBody stats={state.stats} year={year} />}
      </section>
    </>
  )
}

// Sourced from the same listeningYears() the prerenderer uses, so the list
// can't drift from the pages that actually exist, and needs no API call.
function WrappedYearNav({ year }: { year: string }) {
  const years = listeningYears()
  if (years.length < 2) return null
  return (
    <nav className="wrapped-years" aria-label="Year">
      {years.map((y) => {
        const key = String(y)
        return key === year ? (
          <span key={y} className="wrapped-year-link active" aria-current="page">
            {y}
          </span>
        ) : (
          <Link key={y} className="wrapped-year-link" to={`/listening/wrapped/${y}`}>
            {y}
          </Link>
        )
      })}
    </nav>
  )
}

// The previous year and this year's months feed the year-over-year and month-by-month
// cards. Best-effort: completed periods are baked static files, so this is mostly free,
// and any failure just leaves those two cards out — the rest of the deck never waits.
function useExtras(year: string): Pick<WrappedContext, 'previous' | 'months'> {
  const [extras, setExtras] = useState<Pick<WrappedContext, 'previous' | 'months'>>({})

  useEffect(() => {
    let active = true
    const controller = new AbortController()
    setExtras({})
    const quiet = <T,>(p: Promise<T>) => p.catch(() => null)

    const prevKey = String(Number(year) - 1)
    const previous = withinArchive('y', prevKey)
      ? quiet(fetchPeriod('y', prevKey, controller.signal))
      : Promise.resolve(null)

    const nowMonth = currentKey('m')
    const monthKeys = Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`).filter(
      (k) => k <= nowMonth && withinArchive('m', k),
    )
    const months = Promise.all(monthKeys.map((k) => quiet(fetchPeriod('m', k, controller.signal))))

    void Promise.all([previous, months]).then(([prev, ms]) => {
      if (!active) return
      setExtras({ previous: prev, months: ms.filter((m): m is PeriodStats => m !== null) })
    })

    return () => {
      active = false
      controller.abort()
    }
  }, [year])

  return extras
}

function WrappedBody({ stats, year }: { stats: PeriodStats; year: string }) {
  const extras = useExtras(year)
  const cards = buildCards(stats, { ...extras, concerts })
  const traits = deriveTraits(stats)

  // Below the floor the numbers are noise — a Wrapped built on 12 scrobbles
  // would be confidently meaningless.
  if (stats.scrobbles < MIN_SCROBBLES) {
    return (
      <p className="listening-error">
        Not enough listening in {year} to make a story out of — {stats.scrobbles} scrobbles.{' '}
        <Link to={`/listening/${year}`}>See the raw numbers</Link>.
      </p>
    )
  }

  return (
    <>
      <ol className="wrapped-cards">
        {cards.map((card, i) => (
          <WrappedCard key={card.kicker} card={card} index={i} />
        ))}
      </ol>

      {traits.length > 0 && <Traits traits={traits} />}

      <p className="wrapped-more">
        <Link to={`/listening/${year}`}>All the numbers for {year} →</Link>
      </p>
    </>
  )
}

function WrappedCard({ card, index }: { card: Card; index: number }) {
  return (
    <li
      className={card.wide ? 'wrapped-card wide' : 'wrapped-card'}
      style={{ '--i': index } as React.CSSProperties}
    >
      <p className="wrapped-kicker">{card.kicker}</p>
      <p className="wrapped-value">{card.value}</p>
      {card.detail && <p className="wrapped-detail">{card.detail}</p>}
      {card.list && card.list.length > 0 && (
        <ol className={card.wide ? 'wrapped-list wrapped-grid' : 'wrapped-list'} start={card.wide ? undefined : 2}>
          {card.list.map((item, i) => (
            <li key={`${item.label}-${i}`}>
              <span className="wrapped-list-label">
                {item.label}
                {item.sub && <span className="wrapped-list-sub"> · {item.sub}</span>}
              </span>
              {item.note && <span className="wrapped-list-note">{item.note}</span>}
            </li>
          ))}
        </ol>
      )}
    </li>
  )
}

function Traits({ traits }: { traits: Trait[] }) {
  return (
    <section className="wrapped-traits" aria-labelledby="traits-heading">
      <h2 id="traits-heading" className="eyebrow">
        What that makes me
      </h2>
      <ul className="trait-list">
        {traits.map((t) => (
          <li key={t.label}>
            <span className="trait-label">{t.label}</span>
            <span className="trait-detail">{t.detail}</span>
          </li>
        ))}
      </ul>
    </section>
  )
}
