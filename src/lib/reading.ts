// Client for the reading API (Cloudflare Worker in /worker-reading), fetched in the browser
// like /listening. Interfaces mirror the Worker's by hand — not a shared package.

import { imageUrl } from './images'

const API_BASE = import.meta.env.VITE_READING_API ?? 'https://reading.cailinpitt.com'

/** hardcover.app user_books.status_id. Only these two are shown on the page. */
export const STATUS_READING = 2
export const STATUS_READ = 3

export interface Book {
  userBookId: number
  /** user_book_reads.id, or 0 when no session was recorded. Re-reads are rows. */
  readId: number
  title: string
  authors: string | null
  slug: string | null
  /** `/images/reading/…` on R2, or null if the cover isn't mirrored yet. */
  cover: string | null
  pages: number | null
  rating: number | null
  statusId: number
  /** YYYY-MM-DD — hardcover stores dates, not timestamps. */
  startedAt: string | null
  finishedAt: string | null
}

export interface Article {
  id: string
  url: string
  title: string | null
  site: string | null
  excerpt: string | null
  /** `/images/reading/…` on R2 — the page's own copy of the social card. */
  image: string | null
  note: string | null
  readAt: number
  /** Prose words on the page, for a reading-time estimate. Null when unknown. */
  words?: number | null
  /** Gone from the web (see worker-reading/src/rot.ts). */
  dead?: boolean
  /** Wayback snapshot to link instead; only set when dead. */
  archiveUrl?: string | null
  /** First-party copy stored on this site; only set when dead. */
  archivedAt?: number | null
}

export interface ArticlePage {
  articles: Article[]
  /** Opaque; pass straight back to fetchOlderArticles. Null means no more. */
  nextCursor: string | null
}

/** A bare saved link — an interesting page, not something I sat and read.
 *  Rendered as a compact favicon row on /links (no card image, unlike Article). */
export interface Link {
  id: string
  url: string
  title: string | null
  site: string | null
  excerpt: string | null
  note: string | null
  savedAt: number
  dead?: boolean
  archiveUrl?: string | null
  /** First-party copy stored on this site; only set when dead. */
  archivedAt?: number | null
}

export interface LinkPage {
  links: Link[]
  /** Opaque; pass straight back to fetchOlderLinks. Null means no more. */
  nextCursor: string | null
}

export interface BookPage {
  books: Book[]
  /** Opaque; pass straight back to fetchOlderBooks. Null means no more. */
  nextCursor: string | null
}

export interface ReadingBundle extends ArticlePage {
  updatedAt: number
  currentlyReading: Book[]
  /** First page of finished books, newest first. */
  finishedBooks: Book[]
  nextBookCursor: string | null
  /** First page of saved links, newest first. */
  links: Link[]
  nextLinkCursor: string | null
  counts: {
    booksRead: number
    booksThisYear: number
    pagesThisYear: number
    articles: number
    links: number
  }
}

/** Lightweight payload for the homepage strip (see /now.json). */
export interface ReadingNow {
  currentlyReading: Book[]
  /** Shown when nothing is in progress, so the strip is never empty. */
  lastFinished: Book | null
  /** Most recent article, but only if saved today. Null on a quiet day. */
  todaysArticle: Article | null
  /** Most recent link, same today-only rule. */
  todaysLink: Link | null
  updatedAt: number
}

export async function fetchReadingNow(signal?: AbortSignal): Promise<ReadingNow> {
  const res = await fetch(`${API_BASE}/now.json`, { signal })
  if (!res.ok) throw new Error(`Reading API ${res.status}`)
  return res.json() as Promise<ReadingNow>
}

export async function fetchReading(signal?: AbortSignal): Promise<ReadingBundle> {
  const res = await fetch(`${API_BASE}/reading.json`, { signal })
  if (!res.ok) throw new Error(`Reading API ${res.status}`)
  return res.json() as Promise<ReadingBundle>
}

export async function fetchOlderBooks(
  cursor: string,
  limit = 24,
  signal?: AbortSignal,
): Promise<BookPage> {
  const res = await fetch(`${API_BASE}/books?cursor=${encodeURIComponent(cursor)}&limit=${limit}`, {
    signal,
  })
  if (!res.ok) throw new Error(`Reading API ${res.status}`)
  return res.json() as Promise<BookPage>
}

/** Narrows /articles and /links: every word of `q` must match, and `site` is a hostname. */
export interface SavedFilter {
  q?: string
  site?: string
}

function pageQuery(cursor: string | null, limit: number, filter?: SavedFilter): string {
  const params = new URLSearchParams({ limit: String(limit) })
  if (cursor) params.set('cursor', cursor)
  if (filter?.q?.trim()) params.set('q', filter.q.trim())
  if (filter?.site) params.set('site', filter.site)
  return params.toString()
}

export async function fetchArticlePage(
  cursor: string | null,
  filter?: SavedFilter,
  limit = 20,
  signal?: AbortSignal,
): Promise<ArticlePage> {
  const res = await fetch(`${API_BASE}/articles?${pageQuery(cursor, limit, filter)}`, { signal })
  if (!res.ok) throw new Error(`Reading API ${res.status}`)
  return res.json() as Promise<ArticlePage>
}

export const fetchOlderArticles = (cursor: string, limit = 20, signal?: AbortSignal) =>
  fetchArticlePage(cursor, undefined, limit, signal)

export async function fetchArticlesOnDate(
  from: number,
  to: number,
  signal?: AbortSignal,
): Promise<Article[]> {
  const res = await fetch(`${API_BASE}/articles?from=${from}&to=${to}`, { signal })
  if (!res.ok) throw new Error(`Reading API ${res.status}`)
  const data = (await res.json()) as { articles: Article[] }
  return data.articles
}

export async function fetchLinkPage(
  cursor: string | null,
  filter?: SavedFilter,
  limit = 20,
  signal?: AbortSignal,
): Promise<LinkPage> {
  const res = await fetch(`${API_BASE}/links?${pageQuery(cursor, limit, filter)}`, { signal })
  if (!res.ok) throw new Error(`Reading API ${res.status}`)
  return res.json() as Promise<LinkPage>
}

export const fetchOlderLinks = (cursor: string, limit = 20, signal?: AbortSignal) =>
  fetchLinkPage(cursor, undefined, limit, signal)

export interface SavedStats {
  total: number
  thisYear: number
  /** Saves per week, oldest first, ending with the current week. */
  weeks: number[]
  /** YYYY-MM-DD of the Monday the first week starts on. */
  firstWeek: string
  topSites: { host: string; count: number }[]
  /** 0 = Sunday; null when nothing is saved. */
  busiestWeekday: number | null
  longestStreak: number
}

export async function fetchSavedStats(
  kind: 'articles' | 'links',
  signal?: AbortSignal,
): Promise<SavedStats> {
  const res = await fetch(`${API_BASE}/stats?kind=${kind}`, { signal })
  if (!res.ok) throw new Error(`Reading API ${res.status}`)
  return res.json() as Promise<SavedStats>
}

/** Hostname without "www.", matching the Worker's `host` column. Null if unparseable. */
export function hostOf(url: string): string | null {
  try {
    return new URL(url).host.replace(/^www\./, '')
  } catch {
    return null
  }
}

export async function fetchLinksOnDate(
  from: number,
  to: number,
  signal?: AbortSignal,
): Promise<Link[]> {
  const res = await fetch(`${API_BASE}/links?from=${from}&to=${to}`, { signal })
  if (!res.ok) throw new Error(`Reading API ${res.status}`)
  const data = (await res.json()) as { links: Link[] }
  return data.links
}

export async function fetchBooksOnDate(date: string, signal?: AbortSignal): Promise<Book[]> {
  const res = await fetch(`${API_BASE}/books?date=${date}`, { signal })
  if (!res.ok) throw new Error(`Reading API ${res.status}`)
  const data = (await res.json()) as { books: Book[] }
  return data.books
}

/** Covers and social cards are R2 paths; everything else passes through. */
export const readingImage = (src: string | null): string | null => imageUrl(src ?? undefined) ?? null

export const hardcoverUrl = (book: Book): string | null =>
  book.slug ? `https://hardcover.app/books/${book.slug}` : null

/** Where a saved url should take you: the first-party copy once the page is
 *  gone, then the Wayback snapshot, then the original. */
export function savedHref(item: {
  id: string
  url: string
  dead?: boolean
  archivedAt?: number | null
  archiveUrl?: string | null
}): string {
  if (item.dead) {
    if (item.archivedAt) return `${API_BASE}/archive/${item.id}`
    if (item.archiveUrl) return item.archiveUrl
  }
  return item.url
}

/** Readable stand-in when a metadata fetch never got a title: de-slugified last
 *  path segment plus host. Raw URL if it won't parse. */
export function titleFromUrl(url: string): string {
  try {
    const u = new URL(url)
    const host = u.hostname.replace(/^www\./, '')
    const segs = u.pathname.split('/').filter(Boolean)
    let slug = segs.pop() ?? ''
    if (/^\d{4,}$/.test(slug) && segs.length) slug = segs.pop() ?? slug
    const words = decodeURIComponent(slug)
      .replace(/\.[a-z0-9]+$/i, '')
      .replace(/[-_]+/g, ' ')
      .replace(/\s*[\d.]{5,}\s*$/, '')
      .trim()
    if (!words) return host
    return `${words.charAt(0).toUpperCase()}${words.slice(1)} — ${host}`
  } catch {
    return url
  }
}

/** Google's favicon service, keyed by hostname. Null on an unparseable URL. */
export function faviconUrl(url: string): string | null {
  try {
    const { hostname } = new URL(url)
    return `https://www.google.com/s2/favicons?sz=32&domain=${hostname}`
  } catch {
    return null
  }
}

// Hardcover allows half stars; rounded up here rather than adding a third glyph, since the
// accessible label carries the exact value anyway.
export function stars(rating: number | null): string | null {
  if (rating == null || rating <= 0) return null
  const filled = Math.min(5, Math.round(rating))
  return '★'.repeat(filled) + '☆'.repeat(5 - filled)
}

// The API already returns books in finish-date order, so this just walks once and starts a
// new group on year change.
export function booksByYear(books: Book[]): { year: string; books: Book[] }[] {
  const years: { year: string; books: Book[] }[] = []
  for (const book of books) {
    const year = book.finishedAt?.slice(0, 4)
    if (!year) continue
    const last = years[years.length - 1]
    if (last?.year === year) last.books.push(book)
    else years.push({ year, books: [book] })
  }
  return years
}

/** "June 9, 2025" from a YYYY-MM-DD key, without a timezone slip. */
const dateFmt = new Intl.DateTimeFormat('en-US', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

export function formatBookDate(date: string | null): string | null {
  if (!date) return null
  // Parse at noon UTC so the formatter can't push it onto the adjacent day.
  const parsed = new Date(`${date.slice(0, 10)}T12:00:00Z`)
  return Number.isNaN(parsed.getTime()) ? null : dateFmt.format(parsed)
}
