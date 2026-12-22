import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Link, useLoaderData, useNavigate, useParams } from 'react-router-dom'
import { Seo } from '../components/Seo'
import { addDays, dayKey, formatDayLabel, formatNumber, formatTime, keyForOffset } from '../lib/datetime'
import { imageUrl } from '../lib/images'
import { FIRST_LISTENING_YEAR, wrappedDate, wrappedReleaseYears } from '../lib/listeningYears'
import {
  fetchOlderCompactDays,
  fetchTimelineDay,
  fetchTimelineDays,
  type CompactDay,
  type DayHighlights,
} from '../lib/listening'
import {
  faviconUrl,
  fetchArticlesOnDate,
  fetchBooksOnDate,
  fetchLinksOnDate,
  fetchOlderArticles,
  fetchOlderBooks,
  fetchOlderLinks,
  fetchReading,
  hardcoverUrl,
  titleFromUrl,
  type Article,
  type Book,
  type Link as SavedLink,
} from '../lib/reading'
import {
  fetchFilmsOnDate,
  fetchOlderFilms,
  fetchWatching,
  letterboxdUrl,
  stars,
  type Film,
} from '../lib/watching'
import {
  fetchActivitiesOnDate,
  fetchMoving,
  fetchOlderActivities,
  kindIcon,
  summary as activitySummary,
  type Activity,
} from '../lib/moving'
import { fetchNotes, fetchNotesOnDate, fetchOlderNotes, notePath, type Note } from '../lib/notes'
import {
  fetchChess,
  fetchChessOnDate,
  fetchOlderChess,
  gamesLabel,
  ratingLabel,
  recordLabel,
  type ChessDay,
} from '../lib/chess'
import { resolveContext, type ContextSources } from '../lib/notesContext'
import { LinkCard } from '../components/LinkCard'
import { NoteText } from '../components/NoteText'
import type { Photo } from '../lib/photos'
import type { PostSummary } from '../lib/posts'
import { concertPlace, type Concert } from '../lib/concerts'
import {
  buildTimeline,
  datedPhotos,
  onThisDay,
  TIMELINE_OG_CARD,
  timelineDayPath,
  timelineDayUrl,
  type TimelineDay,
} from '../lib/timeline'
import { pageSchema } from '../lib/structuredData'
import { postEdits } from 'virtual:site-index'

interface TimelineData {
  posts: PostSummary[]
  photos: Photo[]
  concerts: Concert[]
}

/** Listening days pulled per page. The Worker caps /days at 14. */
const DAY_PAGE = 14
/** Stops a runaway top-up if a cursor never drains. 10 pages is ~200 items. */
const TOP_UP_LIMIT = 10

/** How long one stream may take before we stop waiting for it and render the rest. A
 * hung request (a stale socket, a wedged middlebox) neither rejects nor fulfills, and
 * this page only renders when every stream settles — so each stream gets a deadline of
 * its own, and a stalled one degrades exactly like a failed one. */
const STREAM_TIMEOUT = 15_000

/** The effect's abort signal, plus a per-stream deadline. */
const streamSignal = (signal: AbortSignal) =>
  AbortSignal.any([signal, AbortSignal.timeout(STREAM_TIMEOUT)])

export async function loader(): Promise<TimelineData> {
  if (!import.meta.env.SSR) {
    // /timeline itself is prerendered, so a client nav there reads the baked-in static
    // loader data instead of re-running this — this branch only actually executes for
    // /timeline/:date, which isn't prerendered (dates aren't known at build time) and so
    // has no static data to read, whether hydrating a direct hit or navigating client-side.
    const { loadDatedPhotos, loadConcerts } = await import('../lib/content.client')
    const { loadPostSummaries } = await import('../lib/blogPosts.client')
    return { posts: loadPostSummaries(), photos: loadDatedPhotos(), concerts: loadConcerts() }
  }
  const { loadDatedPhotos, loadPostSummaries, loadConcerts } = await import('../lib/content.server')
  const [posts, photos, concerts] = await Promise.all([
    loadPostSummaries(),
    loadDatedPhotos(),
    loadConcerts(),
  ])
  return { posts, photos, concerts }
}

/**
 * Pulls a cursor-paged stream until it passes `floor`, so older rows aren't
 * understated. On failure, returns what it has and leaves the cursor alone
 * (instead of throwing/nulling) so one bad endpoint doesn't cost the whole
 * batch its history, and the next click retries just that stream.
 */
async function topUp<T>(
  items: T[],
  cursor: string | null,
  floor: string | null,
  dateOf: (item: T) => string | null,
  load: (cursor: string, signal: AbortSignal) => Promise<{ items: T[]; nextCursor: string | null }>,
  signal: AbortSignal,
): Promise<{ items: T[]; cursor: string | null }> {
  let all = items
  let next = cursor
  for (let page = 0; next && page < TOP_UP_LIMIT; page++) {
    const oldest = all.length ? dateOf(all[all.length - 1]) : null
    // Null floor means listening is exhausted, so show everything left.
    if (floor && oldest && oldest < floor) break
    try {
      // Per-page deadline: a hung page stops just this stream here (the cursor is
      // handed back, so the next click retries it) instead of holding the batch.
      const result = await load(next, streamSignal(signal))
      all = [...all, ...result.items]
      next = result.nextCursor
    } catch {
      return { items: all, cursor: next }
    }
  }
  return { items: all, cursor: next }
}

const bookDate = (book: Book) => book.finishedAt?.slice(0, 10) ?? book.startedAt?.slice(0, 10) ?? null
const filmDate = (film: Film) => film.watchedDate.slice(0, 10)
const activityDate = (activity: Activity) => activity.startDate
const chessDate = (day: ChessDay) => day.date
const loadChess = async (cursor: string, signal: AbortSignal) => {
  const page = await fetchOlderChess(cursor, signal)
  return { items: page.days, nextCursor: page.nextCursor }
}

function useTimeline(posts: PostSummary[], photos: Photo[], concerts: Concert[]) {
  const [days, setDays] = useState<CompactDay[]>([])
  const [articles, setArticles] = useState<Article[]>([])
  const [links, setLinks] = useState<SavedLink[]>([])
  const [books, setBooks] = useState<Book[]>([])
  const [films, setFilms] = useState<Film[]>([])
  const [activities, setActivities] = useState<Activity[]>([])
  const [notes, setNotes] = useState<Note[]>([])
  const [noteCursor, setNoteCursor] = useState<string | null>(null)
  const [chess, setChess] = useState<ChessDay[]>([])
  const [chessCursor, setChessCursor] = useState<string | null>(null)
  const [before, setBefore] = useState<number | null>(null)
  const [articleCursor, setArticleCursor] = useState<string | null>(null)
  const [linkCursor, setLinkCursor] = useState<string | null>(null)
  const [bookCursor, setBookCursor] = useState<string | null>(null)
  const [filmCursor, setFilmCursor] = useState<string | null>(null)
  const [activityCursor, setActivityCursor] = useState<string | null>(null)
  const [ready, setReady] = useState(false)
  const [error, setError] = useState(false)
  const [loading, setLoading] = useState(false)
  const controllerRef = useRef<AbortController | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    controllerRef.current = controller

    // allSettled, not all: this page reads every Worker, so one being down
    // shouldn't blank the page — each stream fails independently instead.
    Promise.allSettled([
      // Compact projection (count + top artist/day), not the full bundle —
      // this page renders no individual track, ~93% of the bundle unused.
      fetchTimelineDays(streamSignal(controller.signal)),
      fetchReading(streamSignal(controller.signal)),
      fetchWatching(streamSignal(controller.signal)),
      fetchMoving(streamSignal(controller.signal)),
      fetchNotes(streamSignal(controller.signal)),
      fetchChess(streamSignal(controller.signal)),
    ]).then(async ([listening, reading, watching, moving, notes, chessResult]) => {
      if (controller.signal.aborted) return

      // Listening's first page (14 days) is deeper than the other streams'
      // default page, so top them up to match or a day near the bottom would
      // show scrobbles but silently drop items not yet paged in.
      let initialFloor: string | null = null
      if (listening.status === 'fulfilled') {
        setDays(listening.value.days)
        setBefore(listening.value.nextBefore)
        initialFloor =
          listening.value.nextBefore != null && listening.value.days.length
            ? listening.value.days[listening.value.days.length - 1].date
            : null
      }

      if (reading.status === 'fulfilled') {
        const [toppedArticles, toppedLinks, toppedBooks] = await Promise.all([
          topUp(
            reading.value.articles,
            reading.value.nextCursor,
            initialFloor,
            (article) => dayKey(article.readAt),
            async (cursor, signal) => {
              const page = await fetchOlderArticles(cursor, 20, signal)
              return { items: page.articles, nextCursor: page.nextCursor }
            },
            controller.signal,
          ),
          topUp(
            reading.value.links ?? [],
            reading.value.nextLinkCursor ?? null,
            initialFloor,
            (link) => dayKey(link.savedAt),
            async (cursor, signal) => {
              const page = await fetchOlderLinks(cursor, 20, signal)
              return { items: page.links, nextCursor: page.nextCursor }
            },
            controller.signal,
          ),
          topUp(
            [...reading.value.currentlyReading, ...reading.value.finishedBooks],
            reading.value.nextBookCursor,
            initialFloor,
            bookDate,
            async (cursor, signal) => {
              const page = await fetchOlderBooks(cursor, 24, signal)
              return { items: page.books, nextCursor: page.nextCursor }
            },
            controller.signal,
          ),
        ])
        setArticles(toppedArticles.items)
        setArticleCursor(toppedArticles.cursor)
        setLinks(toppedLinks.items)
        setLinkCursor(toppedLinks.cursor)
        setBooks(toppedBooks.items)
        setBookCursor(toppedBooks.cursor)
      }
      if (watching.status === 'fulfilled') {
        const toppedFilms = await topUp(
          watching.value.films,
          watching.value.nextCursor,
          initialFloor,
          filmDate,
          async (cursor, signal) => {
            const page = await fetchOlderFilms(cursor, 24, signal)
            return { items: page.films, nextCursor: page.nextCursor }
          },
          controller.signal,
        )
        setFilms(toppedFilms.items)
        setFilmCursor(toppedFilms.cursor)
      }
      if (moving.status === 'fulfilled') {
        const toppedActivities = await topUp(
          moving.value.activities,
          moving.value.nextCursor,
          initialFloor,
          activityDate,
          async (cursor, signal) => {
            const page = await fetchOlderActivities(cursor, 30, signal)
            return { items: page.activities, nextCursor: page.nextCursor }
          },
          controller.signal,
        )
        setActivities(toppedActivities.items)
        setActivityCursor(toppedActivities.cursor)
      }
      if (notes.status === 'fulfilled') {
        const toppedNotes = await topUp(
          notes.value.notes,
          notes.value.nextCursor,
          initialFloor,
          (note) => dayKey(note.createdAt),
          async (cursor, signal) => {
            const page = await fetchOlderNotes(cursor, 25, signal)
            return { items: page.notes, nextCursor: page.nextCursor }
          },
          controller.signal,
        )
        setNotes(toppedNotes.items)
        setNoteCursor(toppedNotes.cursor)
      }

      if (chessResult.status === 'fulfilled') {
        const toppedChess = await topUp(
          chessResult.value.days,
          chessResult.value.nextCursor,
          initialFloor,
          chessDate,
          loadChess,
          controller.signal,
        )
        setChess(toppedChess.items)
        setChessCursor(toppedChess.cursor)
      }

      if (controller.signal.aborted) return

      const streams = [listening, reading, watching, moving, notes, chessResult]
      // Error only when every stream failed (no network/outage/blocker) —
      // anything less, there's still something to show.
      setError(streams.every((result) => result.status === 'rejected'))
      setReady(true)
    })

    return () => controller.abort()
  }, [])

  // Scrobbles are the densest stream, so the oldest loaded day is how far
  // back the page can honestly go.
  const floor = before != null && days.length ? days[days.length - 1].date : null

  const loadMore = useCallback(async () => {
    if (before == null || loading) return
    setLoading(true)
    const controller = new AbortController()
    controllerRef.current = controller
    try {
      const older = await fetchOlderCompactDays(before, DAY_PAGE, streamSignal(controller.signal))
      const nextDays = [...days, ...older.days]
      const nextFloor =
        older.nextBefore != null && nextDays.length ? nextDays[nextDays.length - 1].date : null

      const [nextArticles, nextLinks, nextBooks, nextFilms, nextActivities, nextNotes, nextChess] =
        await Promise.all([
        topUp(
          articles,
          articleCursor,
          nextFloor,
          // Same bucketing buildTimeline uses, so "reached floor" means the
          // same thing here.
          (article) => dayKey(article.readAt),
          async (cursor, signal) => {
            const page = await fetchOlderArticles(cursor, 20, signal)
            return { items: page.articles, nextCursor: page.nextCursor }
          },
          controller.signal,
        ),
        topUp(
          links,
          linkCursor,
          nextFloor,
          (link) => dayKey(link.savedAt),
          async (cursor, signal) => {
            const page = await fetchOlderLinks(cursor, 20, signal)
            return { items: page.links, nextCursor: page.nextCursor }
          },
          controller.signal,
        ),
        topUp(
          books,
          bookCursor,
          nextFloor,
          bookDate,
          async (cursor, signal) => {
            const page = await fetchOlderBooks(cursor, 24, signal)
            return { items: page.books, nextCursor: page.nextCursor }
          },
          controller.signal,
        ),
        topUp(
          films,
          filmCursor,
          nextFloor,
          filmDate,
          async (cursor, signal) => {
            const page = await fetchOlderFilms(cursor, 24, signal)
            return { items: page.films, nextCursor: page.nextCursor }
          },
          controller.signal,
        ),
        topUp(
          activities,
          activityCursor,
          nextFloor,
          activityDate,
          async (cursor, signal) => {
            const page = await fetchOlderActivities(cursor, 30, signal)
            return { items: page.activities, nextCursor: page.nextCursor }
          },
          controller.signal,
        ),
        topUp(
          notes,
          noteCursor,
          nextFloor,
          // Matches buildTimeline's bucketing.
          (note) => dayKey(note.createdAt),
          async (cursor, signal) => {
            const page = await fetchOlderNotes(cursor, 25, signal)
            return { items: page.notes, nextCursor: page.nextCursor }
          },
          controller.signal,
        ),
        topUp(chess, chessCursor, nextFloor, chessDate, loadChess, controller.signal),
      ])

      setDays(nextDays)
      setBefore(older.nextBefore)
      setArticles(nextArticles.items)
      setArticleCursor(nextArticles.cursor)
      setLinks(nextLinks.items)
      setLinkCursor(nextLinks.cursor)
      setBooks(nextBooks.items)
      setBookCursor(nextBooks.cursor)
      setFilms(nextFilms.items)
      setFilmCursor(nextFilms.cursor)
      setActivities(nextActivities.items)
      setActivityCursor(nextActivities.cursor)
      setNotes(nextNotes.items)
      setNoteCursor(nextNotes.cursor)
      setChess(nextChess.items)
      setChessCursor(nextChess.cursor)
    } catch (err) {
      // Stop offering the button rather than looping on a broken endpoint. A
      // timed-out stream (STREAM_TIMEOUT) is transient like a user-caused abort,
      // though — the button stays and the next click retries.
      const name = (err as Error)?.name
      if (name !== 'AbortError' && name !== 'TimeoutError') setBefore(null)
    } finally {
      setLoading(false)
    }
  }, [
    activities,
    activityCursor,
    articleCursor,
    articles,
    before,
    bookCursor,
    books,
    chess,
    chessCursor,
    days,
    filmCursor,
    films,
    linkCursor,
    links,
    loading,
    noteCursor,
    notes,
  ])

  const timeline = useMemo(
    () =>
      buildTimeline({
        days,
        articles,
        links,
        books,
        films,
        activities,
        posts,
        edits: postEdits,
        photos,
        notes,
        concerts,
        chess,
        wrapped: wrappedReleaseYears(keyForOffset(0)),
        floor,
      }),
    [activities, articles, books, chess, concerts, days, films, floor, links, notes, photos, posts],
  )

  return { timeline, ready, error, loading, hasMore: before != null, loadMore }
}

export function Component() {
  const { date } = useParams<{ date?: string }>()
  // /timeline itself is prerendered, so useLoaderData() reads real data there — but
  // vite-react-ssg's client router only ever serves loader data it precomputed at build
  // time, and /timeline/:date has none (dates aren't known then), so this is always null
  // on that route; TimelineDayView loads its own content instead of reading this.
  const data = useLoaderData() as TimelineData | null

  if (date) return <TimelineDayView date={date} />

  const { posts, photos, concerts } = data as TimelineData
  return <TimelineFeed posts={posts} photos={photos} concerts={concerts} />
}

// `new Date('YYYY-MM-DD')` parses as UTC midnight, not local — go through the
// numeric constructor to get the viewer's own local day, matching dayKey().
function localDayRange(date: string): [number, number] {
  const [y, m, d] = date.split('-').map(Number)
  const start = new Date(y, m - 1, d).getTime() / 1000
  return [start, start + 86_400]
}

interface DayFetchState {
  day: TimelineDay | null
  highlights: DayHighlights | null
  posts: PostSummary[]
  photos: Photo[]
  ready: boolean
  error: boolean
}

const EMPTY_STATE: DayFetchState = {
  day: null,
  highlights: null,
  posts: [],
  photos: [],
  ready: false,
  error: false,
}

// One indexed request per stream, scoped to `date` — unlike useTimeline, no paging. Also
// loads posts/photos/concerts itself (see the note in Component()) rather than taking them
// as props, since useLoaderData() never has real data for this route.
function useTimelineDay(date: string): DayFetchState {
  const [state, setState] = useState<DayFetchState>(EMPTY_STATE)

  useEffect(() => {
    setState(EMPTY_STATE)
    const controller = new AbortController()
    const [from, to] = localDayRange(date)

    const staticContent = Promise.all([
      import('../lib/content.client'),
      import('../lib/blogPosts.client'),
    ]).then(([content, blog]) => ({
      posts: blog.loadPostSummaries(),
      photos: content.loadDatedPhotos(),
      concerts: content.loadConcerts(),
    }))

    Promise.allSettled([
      staticContent,
      fetchTimelineDay(date, streamSignal(controller.signal)),
      fetchArticlesOnDate(from, to, streamSignal(controller.signal)),
      fetchLinksOnDate(from, to, streamSignal(controller.signal)),
      fetchBooksOnDate(date, streamSignal(controller.signal)),
      fetchFilmsOnDate(date, streamSignal(controller.signal)),
      fetchActivitiesOnDate(date, streamSignal(controller.signal)),
      fetchNotesOnDate(from, to, streamSignal(controller.signal)),
      fetchChessOnDate(date, streamSignal(controller.signal)),
    ]).then(([staticRes, listening, articles, links, books, films, activities, notes, chess]) => {
      if (controller.signal.aborted) return

      const posts = staticRes.status === 'fulfilled' ? staticRes.value.posts : []
      const photos = staticRes.status === 'fulfilled' ? staticRes.value.photos : []
      const concerts = staticRes.status === 'fulfilled' ? staticRes.value.concerts : []

      // Error only when every day-scoped stream failed; a lost static-content fetch just
      // means posts/photos/concerts read empty for the day, not a page-wide failure.
      const results = [listening, articles, links, books, films, activities, notes, chess]
      if (results.every((r) => r.status === 'rejected')) {
        setState({ ...EMPTY_STATE, ready: true, error: true })
        return
      }

      const timeline = buildTimeline({
        days: listening.status === 'fulfilled' && listening.value ? [listening.value] : [],
        articles: articles.status === 'fulfilled' ? articles.value : [],
        links: links.status === 'fulfilled' ? links.value : [],
        books: books.status === 'fulfilled' ? books.value : [],
        films: films.status === 'fulfilled' ? films.value : [],
        activities: activities.status === 'fulfilled' ? activities.value : [],
        posts: posts.filter((p) => p.date.slice(0, 10) === date),
        edits: postEdits.filter((e) => e.date === date),
        photos: datedPhotos(photos).filter((p) => p.date.slice(0, 10) === date),
        notes: notes.status === 'fulfilled' ? notes.value : [],
        concerts: concerts.filter((c) => c.date === date),
        chess: chess.status === 'fulfilled' ? chess.value : [],
        wrapped: wrappedReleaseYears(keyForOffset(0)).filter((y) => wrappedDate(y) === date),
        floor: null,
      })
      setState({
        day: timeline[0] ?? null,
        highlights: listening.status === 'fulfilled' ? listening.value : null,
        posts,
        photos,
        ready: true,
        error: false,
      })
    })

    return () => controller.abort()
  }, [date])

  return state
}

// Random day picks anywhere from the first year listening was archived to today — see
// FIRST_LISTENING_YEAR in lib/listeningYears.ts (also what /listening/<year>'s static
// paths are built from, so it's the same "how far back does this site's data go" answer).
function randomDate(): string {
  const start = Date.UTC(FIRST_LISTENING_YEAR, 0, 1)
  const uts = start + Math.random() * (Date.now() - start)
  return new Date(uts).toISOString().slice(0, 10)
}

function RandomDayLink({ className }: { className?: string }) {
  const navigate = useNavigate()
  return (
    <button type="button" className={className} onClick={() => navigate(timelineDayPath(randomDate()))}>
      🎲 Random day
    </button>
  )
}

function TimelineDayNav({ date }: { date: string }) {
  const prev = addDays(date, -1)
  const next = addDays(date, 1)

  return (
    <nav className="timeline-day-nav" aria-label="Day">
      <Link to={timelineDayPath(prev)}>← {formatDayLabel(prev)}</Link>
      <RandomDayLink className="timeline-day-nav-random" />
      {next <= keyForOffset(0) && <Link to={timelineDayPath(next)}>{formatDayLabel(next)} →</Link>}
    </nav>
  )
}

function TimelineDayView({ date }: { date: string }) {
  const { day, highlights, posts, photos, ready, error } = useTimelineDay(date)
  const contextSources: ContextSources = { posts, photos, activities: day?.activities ?? [] }
  const label = formatDayLabel(date)

  return (
    <div className="timeline">
      <Seo
        title={label}
        description={`What Cailin Pitt listened to, read, watched, saw, moved, played, wrote, noted, and photographed on ${label}.`}
        path={timelineDayPath(date)}
        image={TIMELINE_OG_CARD}
      />
      <p className="timeline-back">
        <Link to="/timeline">← Timeline</Link>
      </p>
      <TimelineDayNav date={date} />

      {error ? (
        <p className="timeline-error">Could not load the timeline right now. Try again later.</p>
      ) : !ready ? (
        <div className="timeline-skeleton" aria-hidden="true">
          <div className="sk-block" />
        </div>
      ) : day ? (
        <>
          {(highlights?.milestone || highlights?.returning) && (
            <ul className="timeline-highlights">
              {highlights.milestone && (
                <li>
                  🎉 Scrobble #{formatNumber(highlights.milestone.n)} — {highlights.milestone.track},{' '}
                  {highlights.milestone.artist}
                </li>
              )}
              {highlights.returning && (
                <li>
                  🔁 First {highlights.returning.name} play in{' '}
                  {formatNumber(highlights.returning.gapDays)} days
                </li>
              )}
            </ul>
          )}
          <ol className="timeline-days">
            <TimelineRow day={day} context={contextSources} />
          </ol>
        </>
      ) : (
        <p className="timeline-error">Nothing logged for this day.</p>
      )}
    </div>
  )
}

function TimelineJump() {
  const navigate = useNavigate()
  const id = useId()
  const [date, setDate] = useState('')

  return (
    <form
      className="timeline-jump"
      onSubmit={(e) => {
        e.preventDefault()
        if (date) navigate(timelineDayPath(date))
      }}
    >
      <label htmlFor={id}>Jump to a day</label>
      <input
        id={id}
        type="date"
        max={keyForOffset(0)}
        value={date}
        onChange={(e) => setDate(e.target.value)}
      />
      <button type="submit" disabled={!date}>
        Go
      </button>
      <RandomDayLink className="timeline-jump-random" />
    </form>
  )
}

function TimelineFeed({ posts, photos, concerts }: TimelineData) {
  const { timeline, ready, error, loading, hasMore, loadMore } = useTimeline(posts, photos, concerts)

  // Already-loaded activities, for resolveContext() to search when a note
  // references one (see notesContext.ts).
  const activities = useMemo(() => timeline.flatMap((day) => day.activities), [timeline])
  const contextSources: ContextSources = { posts, photos, activities }

  // Today's own row is already the top of the list, so exclude it from "on
  // this day" (see onThisDay() in lib/timeline.ts).
  const monthDay = keyForOffset(0).slice(5)
  const otd = useMemo(
    () => onThisDay(timeline, monthDay).filter((day) => day.date !== keyForOffset(0)),
    [timeline, monthDay],
  )

  return (
    <div className="timeline">
      <Seo
        title="Timeline"
        description="Everything Cailin Pitt listened to, read, watched, saw, moved, played, wrote, noted, and photographed, day by day."
        path="/timeline"
        jsonLd={pageSchema({
          path: '/timeline',
          title: 'Timeline',
          description:
            'Everything Cailin Pitt listened to, read, watched, saw, moved, played, wrote, noted, and photographed, day by day.',
          type: 'CollectionPage',
        })}
      />
      <h1>Timeline</h1>
      <p>
        One row per day, pulling together all of the logs on the website.
      </p>

      <TimelineJump />

      {/* error means every stream failed; set alongside ready, not instead of it. */}
      {error ? (
        <p className="timeline-error">Could not load the timeline right now. Try again later.</p>
      ) : !ready ? (
        <div className="timeline-skeleton" aria-hidden="true">
          <div className="sk-block" />
          <div className="sk-block" />
          <div className="sk-block" />
        </div>
      ) : (
        <>
          {otd.length > 0 && (
            <section className="timeline-otd" aria-labelledby="timeline-otd-heading">
              <h2 id="timeline-otd-heading" className="eyebrow">
                On this day
              </h2>
              <ol className="timeline-days">
                {otd.map((day) => (
                  <TimelineRow key={day.date} day={day} context={contextSources} />
                ))}
              </ol>
            </section>
          )}

          <ol className="timeline-days">
            {timeline.map((day) => (
              <TimelineRow key={day.date} day={day} context={contextSources} />
            ))}
          </ol>
          {hasMore && (
            <button className="load-more" onClick={loadMore} disabled={loading}>
              {loading ? 'Loading…' : 'Load older days'}
            </button>
          )}
        </>
      )}
    </div>
  )
}

function TimelineDayLink({ date }: { date: string }) {
  const [copied, setCopied] = useState(false)

  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 2000)
    return () => clearTimeout(timer)
  }, [copied])

  const copy = async () => {
    try {
      await navigator.clipboard.writeText(timelineDayUrl(date))
      setCopied(true)
    } catch {
      // clipboard unavailable; the link still navigates
    }
  }

  return (
    <Link
      to={timelineDayPath(date)}
      className="timeline-permalink"
      onClick={copy}
      aria-label={`Copy link to ${formatDayLabel(date)}`}
    >
      #
      {copied && (
        <span className="timeline-permalink-copied" role="status" aria-live="polite">
          Copied
        </span>
      )}
    </Link>
  )
}

function TimelineRow({ day, context }: { day: TimelineDay; context?: ContextSources }) {
  // "Today 2026"/"Yesterday 2026" reads oddly — the year only earns its place next to an
  // actual weekday/date.
  const relative = day.date === keyForOffset(0) || day.date === keyForOffset(-1)
  const label = relative ? formatDayLabel(day.date) : `${formatDayLabel(day.date)} ${day.date.slice(0, 4)}`

  return (
    <li className="timeline-day">
      <h2 className="timeline-date">
        <span className="timeline-date-label">{label}</span>
        <TimelineDayLink date={day.date} />
      </h2>
      <ul className="timeline-events">
        {day.scrobbles > 0 && (
          <li className="timeline-event" data-stream="listening">
            <span className="timeline-icon" aria-hidden="true">
              🎧
            </span>
            <span>
              <Link to="/listening">
                {formatNumber(day.scrobbles)} {day.scrobbles === 1 ? 'scrobble' : 'scrobbles'}
              </Link>
              {day.topArtist && <span className="timeline-detail"> · top: {day.topArtist}</span>}
            </span>
          </li>
        )}

        {day.articles.length > 0 && (
          <li className="timeline-event" data-stream="reading">
            <span className="timeline-icon" aria-hidden="true">
              📰
            </span>
            <span>
              <span className="timeline-label">
                {day.articles.length} {day.articles.length === 1 ? 'article' : 'articles'} saved
              </span>
              <ul className="timeline-sublist">
                {day.articles.map((article) => {
                  const favicon = faviconUrl(article.url)
                  return (
                    <li key={article.id}>
                      {favicon && (
                        <img
                          className="article-favicon"
                          src={favicon}
                          alt=""
                          width={16}
                          height={16}
                          loading="lazy"
                          onError={(e) => {
                            e.currentTarget.style.display = 'none'
                          }}
                        />
                      )}
                      <a href={article.url} target="_blank" rel="noopener noreferrer">
                        {article.title || titleFromUrl(article.url)}
                      </a>
                      <span className="timeline-detail">
                        {article.site && ` — ${article.site}`} · {formatTime(article.readAt)}
                      </span>
                    </li>
                  )
                })}
              </ul>
            </span>
          </li>
        )}

        {day.links.length > 0 && (
          <li className="timeline-event" data-stream="reading">
            <span className="timeline-icon" aria-hidden="true">
              🔗
            </span>
            <span>
              <span className="timeline-label">
                {day.links.length} {day.links.length === 1 ? 'link' : 'links'} saved
              </span>
              <ul className="timeline-sublist">
                {day.links.map((link) => {
                  const favicon = faviconUrl(link.url)
                  return (
                    <li key={link.id}>
                      {favicon && (
                        <img
                          className="article-favicon"
                          src={favicon}
                          alt=""
                          width={16}
                          height={16}
                          loading="lazy"
                          onError={(e) => {
                            e.currentTarget.style.display = 'none'
                          }}
                        />
                      )}
                      <a href={link.url} target="_blank" rel="noopener noreferrer">
                        {link.title || titleFromUrl(link.url)}
                      </a>
                      <span className="timeline-detail">
                        {link.site && ` — ${link.site}`} · {formatTime(link.savedAt)}
                      </span>
                    </li>
                  )
                })}
              </ul>
            </span>
          </li>
        )}

        {day.booksFinished.map((book) => (
          <BookEvent key={`fin-${book.userBookId}-${book.readId}`} book={book} verb="Finished reading" />
        ))}
        {day.booksStarted.map((book) => (
          <BookEvent key={`start-${book.userBookId}-${book.readId}`} book={book} verb="Started reading" />
        ))}

        {day.films.length === 1 && <FilmEvent film={day.films[0]} />}
        {day.films.length > 1 && (
          <li className="timeline-event" data-stream="watching">
            <span className="timeline-icon" aria-hidden="true">
              🎬
            </span>
            <span>
              <span className="timeline-label">
                <Link to="/watching">
                  {day.films.length} films watched
                </Link>
              </span>
              <ul className="timeline-sublist">
                {day.films.map((film) => (
                  <li key={film.id}>
                    <FilmLabel film={film} />
                  </li>
                ))}
              </ul>
            </span>
          </li>
        )}

        {day.concerts.map((concert) => (
          <ConcertEvent key={concert.id} concert={concert} />
        ))}

        {day.wrapped.map((year) => (
          <li className="timeline-event" data-stream="listening" key={`wrapped:${year}`}>
            <span className="timeline-icon" aria-hidden="true">
              🎁
            </span>
            <span>
              <span className="timeline-label">Wrapped</span>{' '}
              <Link to={`/listening/wrapped/${year}`}>my {year} in music</Link>
            </span>
          </li>
        ))}

        {day.activities.map((activity) => (
          <li className="timeline-event" data-stream="moving" key={activity.id}>
            <span className="timeline-icon" aria-hidden="true">
              {kindIcon(activity.kind)}
            </span>
            <span>
              <Link to="/moving">{activitySummary(activity)}</Link>
            </span>
          </li>
        ))}

        {day.chess.flatMap(({ kinds }) =>
          kinds.map((k) => {
            const rating = ratingLabel(k)
            return (
              <li className="timeline-event" data-stream="chess" key={`chess:${k.kind}`}>
                <span className="timeline-icon" aria-hidden="true">
                  ♟️
                </span>
                <span>
                  <span className="timeline-label">Played</span> {gamesLabel(k.games, k.kind)}
                  <span className="timeline-detail">
                    {' '}
                    · {recordLabel(k)}
                    {rating && ` · rating ${rating}`}
                  </span>
                </span>
              </li>
            )
          }),
        )}

        {day.posts.map((post) => (
          <li className="timeline-event" data-stream="writing" key={post.path}>
            <span className="timeline-icon" aria-hidden="true">
              ✍️
            </span>
            <span>
              <span className="timeline-label">Published</span> <Link to={post.path}>{post.title}</Link>
            </span>
          </li>
        ))}

        {day.editedPosts.map((post) => (
          <li className="timeline-event" data-stream="writing" key={`edited:${post.path}`}>
            <span className="timeline-icon" aria-hidden="true">
              ✏️
            </span>
            <span>
              <span className="timeline-label">Updated</span> <Link to={post.path}>{post.title}</Link>
            </span>
          </li>
        ))}

        {day.notes.length > 0 && (
          <li className="timeline-event" data-stream="notes">
            <span className="timeline-icon" aria-hidden="true">
              💬
            </span>
            <span>
              <span className="timeline-label">
                {day.notes.length} {day.notes.length === 1 ? 'note' : 'notes'}
              </span>
              <ul className="timeline-sublist">
                {day.notes.map((note) => {
                  const noteContext = resolveContext(note.contextType, note.contextRef, context)
                  return (
                    <li key={note.id}>
                      <a className="timeline-note" href={notePath(note.id)}>
                        <NoteText text={note.text} />
                      </a>
                      <LinkCard note={note} />
                      {noteContext && (
                        <p className="note-context">
                          <span aria-hidden="true">{noteContext.icon}</span> re:{' '}
                          {noteContext.href ? (
                            <Link to={noteContext.href}>{noteContext.text}</Link>
                          ) : (
                            noteContext.text
                          )}
                        </p>
                      )}
                      <span className="timeline-detail">{formatTime(note.createdAt)}</span>
                    </li>
                  )
                })}
              </ul>
            </span>
          </li>
        )}

        {day.photos.length > 0 && (
          <li className="timeline-event" data-stream="photos">
            <span className="timeline-icon" aria-hidden="true">
              📸
            </span>
            <span>
              <span className="timeline-label">
                {day.photos.length} {day.photos.length === 1 ? 'photo' : 'photos'}
              </span>{' '}
              <Link to="/photos">in the feed</Link>
              <ul className="timeline-thumbs">
                {day.photos.map((photo) => (
                  <li key={photo.id}>
                    <Link to={`/photos/${photo.id}`}>
                      <img
                        src={imageUrl(photo.thumb ?? photo.src)}
                        alt={photo.alt}
                        loading="lazy"
                        decoding="async"
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            </span>
          </li>
        )}
      </ul>
    </li>
  )
}

function FilmEvent({ film }: { film: Film }) {
  return (
    <li className="timeline-event" data-stream="watching">
      <span className="timeline-icon" aria-hidden="true">
        🎬
      </span>
      <span>
        <span className="timeline-label">Watched</span>{' '}
        <FilmLabel film={film} />
      </span>
    </li>
  )
}

/** The film's name and, after it in muted text, notes about the viewing:
    its rating and, if a rewatch, a rewatch marker. */
function FilmLabel({ film }: { film: Film }) {
  const href = letterboxdUrl(film)
  // Year is part of the title text ("Tag (2018)"); rating/rewatch are notes
  // about the viewing and go in the muted clause after, either optional.
  const name = `${film.title}${film.year ? ` (${film.year})` : ''}`
  const detail = [stars(film.rating), film.rewatch ? 'rewatch' : null].filter(Boolean).join(' · ')

  return (
    <>
      {href ? (
        <a href={href} target="_blank" rel="noopener noreferrer">
          {name}
        </a>
      ) : (
        name
      )}
      {detail && <span className="timeline-detail"> · {detail}</span>}
    </>
  )
}

function ConcertEvent({ concert }: { concert: Concert }) {
  const lineup = concert.artists.join(' / ')
  const place = concertPlace(concert)

  return (
    <li className="timeline-event" data-stream="concerts">
      <span className="timeline-icon" aria-hidden="true">
        🎤
      </span>
      <span>
        <span className="timeline-label">Saw</span>{' '}
        {concert.url ? (
          <a href={concert.url} target="_blank" rel="noopener noreferrer">
            {lineup}
          </a>
        ) : (
          lineup
        )}
        {place && <span className="timeline-detail"> · {place}</span>}
        {concert.name && <span className="timeline-detail"> · {concert.name}</span>}
      </span>
    </li>
  )
}

function BookEvent({ book, verb }: { book: Book; verb: 'Finished reading' | 'Started reading' }) {
  const href = hardcoverUrl(book)
  return (
    <li className="timeline-event" data-stream="reading">
      <span className="timeline-icon" aria-hidden="true">
        📚
      </span>
      <span>
        <span className="timeline-label">{verb}</span>{' '}
        {href ? (
          <a href={href} target="_blank" rel="noopener noreferrer">
            {book.title}
          </a>
        ) : (
          book.title
        )}
        {book.authors && <span className="timeline-detail"> — {book.authors}</span>}
      </span>
    </li>
  )
}
