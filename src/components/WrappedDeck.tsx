// The look of /listening/wrapped: loud colour tiles on the page, and a full-screen story
// player that steps through the same cards one at a time. Mobile is the primary target —
// the story fills a phone screen (dvh + safe areas) and is driven by taps and swipes;
// on wider screens it sits in a phone-shaped frame.

import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { Card, Trait } from '../lib/wrapped'

/** Seconds a story slide holds before moving on. Lists get longer — there's more to read. */
const SLIDE_SECONDS = 6
const LIST_SLIDE_SECONDS = 9

const PALETTES = 8
const SHAPES = ['burst', 'rings', 'blob', 'stripes', 'squiggle', 'dots', 'star'] as const
type Shape = (typeof SHAPES)[number]

const paletteOf = (i: number) => i % PALETTES
const shapeOf = (i: number): Shape => SHAPES[i % SHAPES.length]

/** Long titles step the type down so a track name never blows out the card. */
function sizeOf(value: string): 'xl' | 'l' | 'm' | 's' {
  const n = value.length
  if (n <= 9) return 'xl'
  if (n <= 18) return 'l'
  if (n <= 30) return 'm'
  return 's'
}

export function ShapeArt({ shape }: { shape: Shape }) {
  // Decorative only; accent-coloured via currentColor.
  const common = { className: `wf-shape wf-shape-${shape}`, 'aria-hidden': true, focusable: false } as const
  switch (shape) {
    case 'burst':
      return (
        <svg {...common} viewBox="0 0 200 200">
          {Array.from({ length: 16 }, (_, i) => (
            <rect key={i} x="96" y="4" width="8" height="60" rx="4" fill="currentColor" transform={`rotate(${i * 22.5} 100 100)`} />
          ))}
          <circle cx="100" cy="100" r="30" fill="currentColor" />
        </svg>
      )
    case 'rings':
      return (
        <svg {...common} viewBox="0 0 200 200">
          {[90, 70, 50, 30].map((r) => (
            <circle key={r} cx="100" cy="100" r={r} fill="none" stroke="currentColor" strokeWidth="9" />
          ))}
        </svg>
      )
    case 'blob':
      return (
        <svg {...common} viewBox="0 0 200 200">
          <path
            fill="currentColor"
            d="M43.5,-61.2C55.3,-50.9,63,-36.6,68.3,-21.1C73.6,-5.6,76.4,11.2,70.9,24.9C65.4,38.6,51.5,49.3,36.5,58.4C21.5,67.5,5.4,75,-11.7,75.3C-28.8,75.6,-46.9,68.7,-58.6,55.8C-70.3,42.9,-75.6,24,-74.8,6.1C-74,-11.8,-67.1,-28.7,-55.8,-39.4C-44.5,-50.1,-28.8,-54.6,-13.7,-60.8C1.4,-67,31.7,-71.5,43.5,-61.2Z"
            transform="translate(100 100)"
          />
        </svg>
      )
    case 'stripes':
      return (
        <svg {...common} viewBox="0 0 200 200">
          {[0, 1, 2, 3, 4].map((i) => (
            <rect key={i} x="-40" y={20 + i * 36} width="280" height="18" rx="9" fill="currentColor" transform="rotate(-20 100 100)" />
          ))}
        </svg>
      )
    case 'squiggle':
      return (
        <svg {...common} viewBox="0 0 200 120">
          <path
            d="M5 60 Q 25 10, 45 60 T 85 60 T 125 60 T 165 60 T 205 60"
            fill="none"
            stroke="currentColor"
            strokeWidth="14"
            strokeLinecap="round"
          />
        </svg>
      )
    case 'dots':
      return (
        <svg {...common} viewBox="0 0 200 200">
          {Array.from({ length: 25 }, (_, i) => (
            <circle key={i} cx={20 + (i % 5) * 40} cy={20 + Math.floor(i / 5) * 40} r="9" fill="currentColor" />
          ))}
        </svg>
      )
    case 'star':
      return (
        <svg {...common} viewBox="0 0 200 200">
          <path
            fill="currentColor"
            d="M100 0 L118 72 L190 46 L136 100 L190 154 L118 128 L100 200 L82 128 L10 154 L64 100 L10 46 L82 72 Z"
          />
        </svg>
      )
  }
}

/** One card's face. Shared by the page grid and the story, so the two always match. */
export function CardFace({ card, index, mode }: { card: Card; index: number; mode: 'tile' | 'story' }) {
  return (
    <div className={`wf wf-p${paletteOf(index)} wf-${mode}`}>
      <ShapeArt shape={shapeOf(index)} />
      <div className="wf-body">
        <p className="wf-kicker">{card.kicker}</p>
        <p className={`wf-value wf-${sizeOf(card.value)}`}>{card.value}</p>
        {card.detail && <p className="wf-detail">{card.detail}</p>}
        {card.list && card.list.length > 0 && (
          <ol className={card.wide ? 'wf-list wf-months' : 'wf-list'}>
            {card.list.map((item, i) => (
              <li key={`${item.label}-${i}`} style={{ '--n': i } as CSSProperties}>
                <span className="wf-rank">{card.wide ? item.note : i + 2}</span>
                <span className="wf-item">
                  {item.label}
                  {item.sub && <span className="wf-sub">{item.sub}</span>}
                </span>
                {!card.wide && item.note && <span className="wf-note">{item.note}</span>}
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  )
}

export function WrappedGrid({ cards, onOpen }: { cards: Card[]; onOpen: (i: number) => void }) {
  return (
    <ol className="wf-grid">
      {cards.map((card, i) => (
        <li key={card.kicker} className={card.wide || i === 0 ? 'wf-cell wf-span' : 'wf-cell'}>
          <button
            type="button"
            className="wf-open"
            onClick={() => onOpen(i)}
            aria-label={`${card.kicker}: ${card.value}. Play from here`}
          >
            <CardFace card={card} index={i} mode="tile" />
          </button>
        </li>
      ))}
    </ol>
  )
}

export function TraitStickers({ traits }: { traits: Trait[] }) {
  return (
    <ul className="wf-stickers">
      {traits.map((t, i) => (
        <li key={t.label} className={`wf-sticker wf-p${paletteOf(i + 3)}`} style={{ '--n': i } as CSSProperties}>
          <span className="wf-sticker-label">{t.label}</span>
          <span className="wf-sticker-detail">{t.detail}</span>
        </li>
      ))}
    </ul>
  )
}

type Slide =
  | { kind: 'intro' }
  | { kind: 'card'; card: Card; index: number }
  | { kind: 'traits' }
  | { kind: 'outro' }

/**
 * Full-screen story. `start` is a card index (the intro sits before card 0). Closing
 * hands focus back to whatever opened it.
 */
export function WrappedStory({
  cards,
  traits,
  year,
  start,
  onClose,
  onSlide,
}: {
  cards: Card[]
  traits: Trait[]
  year: string
  start: number
  onClose: () => void
  /** Reports the current card index (null on intro/traits/outro), to keep the URL in step. */
  onSlide?: (cardIndex: number | null) => void
}) {
  const slides: Slide[] = [
    { kind: 'intro' },
    ...cards.map((card, index) => ({ kind: 'card' as const, card, index })),
    ...(traits.length ? [{ kind: 'traits' as const }] : []),
    { kind: 'outro' },
  ]
  const [at, setAt] = useState(() => Math.min(Math.max(start + 1, 0), slides.length - 1))
  const [paused, setPaused] = useState(false)
  const reduced = usePrefersReducedMotion()
  const closeRef = useRef<HTMLButtonElement>(null)
  const last = slides.length - 1
  const slide = slides[at]

  const go = useCallback((delta: number) => setAt((i) => Math.min(Math.max(i + delta, 0), last)), [last])

  // A primitive, not `slide`: that object is rebuilt every render, and reporting on every
  // render would loop through the URL update.
  const cardIndex = slide.kind === 'card' ? slide.index : null
  useEffect(() => {
    onSlide?.(cardIndex)
  }, [cardIndex, onSlide])

  // Body scroll lock + focus, restored on close.
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null
    const overflow = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    closeRef.current?.focus()
    return () => {
      document.body.style.overflow = overflow
      opener?.focus?.()
    }
  }, [])

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
      else if (e.key === 'ArrowRight' || e.key === ' ') {
        e.preventDefault()
        go(1)
      } else if (e.key === 'ArrowLeft') go(-1)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go, onClose])

  // Auto-advance. Off for reduced motion, while held, and on the last slide.
  const seconds = slide.kind === 'card' && slide.card.list?.length ? LIST_SLIDE_SECONDS : SLIDE_SECONDS
  const auto = !reduced && !paused && at < last
  useEffect(() => {
    if (!auto) return
    const t = window.setTimeout(() => go(1), seconds * 1000)
    return () => window.clearTimeout(t)
  }, [auto, at, seconds, go])

  // Tap left third = back, the rest = forward; a horizontal swipe does the same; holding pauses.
  const down = useRef<{ x: number; y: number; t: number } | null>(null)
  const onPointerDown = (e: React.PointerEvent) => {
    down.current = { x: e.clientX, y: e.clientY, t: Date.now() }
    setPaused(true)
  }
  const onPointerUp = (e: React.PointerEvent) => {
    const d = down.current
    down.current = null
    setPaused(false)
    if (!d) return
    const dx = e.clientX - d.x
    const dy = e.clientY - d.y
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) return go(dx < 0 ? 1 : -1)
    // A long hold was a pause, not a tap.
    if (Date.now() - d.t > 400 || Math.abs(dx) > 10 || Math.abs(dy) > 10) return
    const rect = (e.currentTarget as HTMLElement).getBoundingClientRect()
    go(e.clientX - rect.left < rect.width / 3 ? -1 : 1)
  }

  return (
    <div className="ws" role="dialog" aria-modal="true" aria-label={`${year} in music, story`}>
      <div className="ws-frame">
        <div className="ws-progress" aria-hidden="true">
          {slides.map((_, i) => (
            <span key={i} className={i < at ? 'done' : i === at ? 'now' : undefined}>
              {i === at && (
                <i
                  key={at}
                  style={{ animationDuration: `${seconds}s`, animationPlayState: auto ? 'running' : 'paused' }}
                  className={auto ? undefined : 'held'}
                />
              )}
            </span>
          ))}
        </div>

        <button ref={closeRef} type="button" className="ws-close" onClick={onClose} aria-label="Close story">
          ×
        </button>

        <div
          className="ws-stage"
          onPointerDown={onPointerDown}
          onPointerUp={onPointerUp}
          onPointerCancel={() => {
            down.current = null
            setPaused(false)
          }}
          onContextMenu={(e) => e.preventDefault()}
        >
          <div key={at} className="ws-slide" aria-live="polite">
            {renderSlide(slide, { year, traits, cards, restart: () => setAt(0), onClose })}
          </div>
        </div>

        <div className="ws-sr">
          <button type="button" onClick={() => go(-1)} disabled={at === 0}>
            Previous
          </button>
          <button type="button" onClick={() => go(1)} disabled={at === last}>
            Next
          </button>
        </div>
      </div>
    </div>
  )
}

function renderSlide(
  slide: Slide,
  ctx: { year: string; traits: Trait[]; cards: Card[]; restart: () => void; onClose: () => void },
): ReactNode {
  switch (slide.kind) {
    case 'intro':
      return (
        <div className="wf wf-story wf-intro">
          <ShapeArt shape="burst" />
          <ShapeArt shape="squiggle" />
          <div className="wf-body">
            <p className="wf-kicker">Cailin's</p>
            <p className="wf-year">{ctx.year}</p>
            <p className="wf-value wf-l">in music</p>
            <p className="wf-detail">Tap to start →</p>
          </div>
        </div>
      )
    case 'card':
      return <CardFace card={slide.card} index={slide.index} mode="story" />
    case 'traits':
      return (
        <div className="wf wf-story wf-p6">
          <ShapeArt shape="dots" />
          <div className="wf-body">
            <p className="wf-kicker">What that makes me</p>
            <TraitStickers traits={ctx.traits} />
          </div>
        </div>
      )
    case 'outro':
      return (
        <div className="wf wf-story wf-outro">
          <ShapeArt shape="star" />
          <div className="wf-body">
            <p className="wf-kicker">That was</p>
            <p className="wf-year">{ctx.year}</p>
            <p className="wf-detail">{ctx.cards.length} cards of it, anyway.</p>
            {/* These stop the stage's tap handler so they act as buttons, not "next". */}
            <div className="wf-actions" onPointerDown={(e) => e.stopPropagation()} onPointerUp={(e) => e.stopPropagation()}>
              <button type="button" className="wf-btn" onClick={ctx.restart}>
                Replay
              </button>
              <Link className="wf-btn ghost" to={`/listening/${ctx.year}`}>
                All the numbers
              </Link>
            </div>
          </div>
        </div>
      )
  }
}

function usePrefersReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false)
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReduced(mq.matches)
    const on = () => setReduced(mq.matches)
    mq.addEventListener('change', on)
    return () => mq.removeEventListener('change', on)
  }, [])
  return reduced
}

/**
 * True during December, the month a year's wrapped is worth shouting about. Decided after
 * mount, never during render: pages are prerendered, so a render-time check would bake in
 * whatever month the build ran and then mismatch on hydration.
 */
export function useIsWrappedSeason(): boolean {
  const [season, setSeason] = useState(false)
  useEffect(() => {
    setSeason(new Date().getMonth() === 11)
  }, [])
  return season
}

/** /listening's December banner — the wrapped page's own visual language, in one tile. */
export function WrappedCallout({ year, teaser }: { year: string; teaser?: string | null }) {
  return (
    <Link className="wf-callout" to={`/listening/wrapped/${year}`} aria-label={`See my ${year} wrapped`}>
      <div className="wf wf-tile wf-intro">
        <ShapeArt shape="burst" />
        <ShapeArt shape="squiggle" />
        <div className="wf-body">
          <p className="wf-kicker">Out now</p>
          <p className="wf-callout-title">
            <span className="wf-year">{year}</span>
            <span className="wf-callout-sub">wrapped</span>
          </p>
          {teaser && <p className="wf-detail">{teaser}</p>}
          <span className="wf-play wf-callout-play" aria-hidden="true">
            <span className="wf-play-icon">→</span>
            See my {year}
          </span>
        </div>
      </div>
    </Link>
  )
}
