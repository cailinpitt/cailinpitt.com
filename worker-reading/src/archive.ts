// First-party HTML archive: a copy of each saved page in R2, so a dead link
// still has somewhere to go even when the Wayback Machine never captured it.
//
// Keys are `archive/reading/<id>.html` — the same id as the D1 row (a hash of
// the canonical url), so a copy survives a move between articles and links and
// a re-save reuses it. The original url and save date ride along in the object's
// custom metadata, so GET /archive/<id> can serve a copy whose row was deleted.
//
// Capture happens at save time (fire-and-forget from /ingest) and for the
// existing archive via POST /archive (backfillArchive). A page that is already
// dead falls back to the closest Wayback capture's raw HTML (`id_` = unmodified,
// no toolbar or rewritten urls).

import { annotateHtml } from './annotate'
import { HONEST_UA, UNFURL_UA } from './metadata'
import { findSnapshot } from './rot'

const PREFIX = 'archive/reading/'

/** Matches images.ts: these objects are never rewritten, so cache them for a year. */
const CACHE_CONTROL = 'public, max-age=31536000, immutable'

/** Refuse anything larger than this. Measured articles average ~200 KB. */
const MAX_BYTES = 5 * 1024 * 1024

/** Give up on a slow origin rather than hold the invocation open. */
const TIMEOUT_MS = 10_000

/** Backfill tries per page before it is left alone (dead with no snapshot, blocked). */
export const MAX_ARCHIVE_ATTEMPTS = 3

/** Rows per backfill pass. Politeness to the origins, not our budget, is the limit. */
const BACKFILL_BATCH = 8

export const archiveKey = (id: string): string => `${PREFIX}${id}.html`

type FetchResult = { status: 'ok'; html: string } | { status: 'retry' } | { status: 'dead' }

/** One fetch, classified the way metadata.ts classifies: retry on a block, dead on a 404. */
async function fetchOnce(url: string, ua: string): Promise<FetchResult> {
  let res: Response
  try {
    res = await fetch(url, {
      headers: { 'user-agent': ua, accept: 'text/html,application/xhtml+xml' },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
  } catch {
    // A timeout or connection error may clear on the next UA.
    return { status: 'retry' }
  }

  if ([403, 406, 429, 451].includes(res.status) || res.status >= 500) return { status: 'retry' }
  if (!res.ok || !res.body) return { status: 'dead' }
  if (!(res.headers.get('content-type') ?? '').includes('html')) return { status: 'dead' }

  const html = await readCapped(res.body, MAX_BYTES)
  return html ? { status: 'ok', html } : { status: 'dead' }
}

/** The page's HTML, or null when it can't be fetched (dead, blocked, or too big). */
export async function fetchHtml(url: string): Promise<string | null> {
  for (const ua of [HONEST_UA, UNFURL_UA]) {
    const result = await fetchOnce(url, ua)
    if (result.status === 'ok') return result.html
    if (result.status === 'dead') return null
  }
  return null
}

/**
 * The closest Wayback capture's raw HTML. The backfill's fallback for pages
 * that are already dead — the live fetch 404s, but a capture from the day the
 * page was saved usually exists.
 */
async function fetchWaybackHtml(url: string, savedAt: number): Promise<string | null> {
  const snapshot = await findSnapshot(url, savedAt)
  if (!snapshot) return null
  // `id_` after the timestamp = the unmodified capture, no Wayback toolbar.
  const raw = snapshot.replace(/\/web\/(\d{14})\//, '/web/$1id_/')
  try {
    const res = await fetch(raw, {
      headers: { 'user-agent': HONEST_UA },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    })
    if (!res.ok || !res.body) return null
    const html = await readCapped(res.body, MAX_BYTES)
    return html || null
  } catch {
    return null
  }
}

/** Read a body to a string, refusing anything over `max` bytes. */
async function readCapped(body: ReadableStream, max: number): Promise<string | null> {
  const reader = body.getReader()
  const chunks: Uint8Array[] = []
  let read = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      if (!value) continue
      read += value.byteLength
      if (read > max) return null
      chunks.push(value)
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
  if (!chunks.length) return null
  const total = chunks.reduce((n, c) => n + c.byteLength, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const c of chunks) {
    out.set(c, offset)
    offset += c.byteLength
  }
  return new TextDecoder().decode(out)
}

/**
 * Fetch + store one page. Returns the unix seconds the copy was written, or
 * null when nothing could be stored. `savedAt` is the row's read/saved time —
 * it goes into the object metadata for the banner, not the fetch time.
 */
export async function archivePage(
  env: Env,
  id: string,
  url: string,
  savedAt: number,
  opts: { wayback?: boolean } = {},
): Promise<number | null> {
  let html = await fetchHtml(url)
  if (!html && opts.wayback) html = await fetchWaybackHtml(url, savedAt)
  if (!html) return null

  try {
    await env.IMAGES.put(archiveKey(id), html, {
      httpMetadata: { contentType: 'text/html; charset=utf-8', cacheControl: CACHE_CONTROL },
      customMetadata: { 'x-archive-url': url, 'x-archive-saved': String(savedAt) },
    })
  } catch (err) {
    console.error(`archivePage: R2 put failed for ${url}:`, err)
    return null
  }
  return Math.floor(Date.now() / 1000)
}

/** Fire-and-forget from /ingest: archive the page and stamp the row. */
export async function archiveAndMark(
  env: Env,
  table: 'articles' | 'links',
  id: string,
  url: string,
  savedAt: number,
): Promise<void> {
  // A move carries archived_at over, and a re-save never gets here — so a set
  // value means the copy already exists and the fetch would be wasted.
  const row = await env.DB.prepare(`SELECT archived_at FROM ${table} WHERE id = ?1`)
    .bind(id)
    .first<{ archived_at: number | null }>()
  if (row?.archived_at) return

  const at = await archivePage(env, id, url, savedAt)
  if (!at) return
  await env.DB.prepare(`UPDATE ${table} SET archived_at = ?2 WHERE id = ?1`).bind(id, at).run()
}

export interface ArchiveBackfillResult {
  archived: number
  failed: number
  /** Rows still archivable (unarchived and under the attempt cap). */
  remaining: number
}

/**
 * Archive up to BACKFILL_BATCH unarchived pages, oldest first, across both
 * tables. A page that fails (dead with no snapshot, or blocked) is retried up
 * to MAX_ARCHIVE_ATTEMPTS passes, then left alone so it can't block the rest.
 */
export async function backfillArchive(env: Env): Promise<ArchiveBackfillResult> {
  const result: ArchiveBackfillResult = { archived: 0, failed: 0, remaining: 0 }

  for (const [table, tsCol] of [
    ['articles', 'read_at'],
    ['links', 'saved_at'],
  ] as const) {
    const { results } = await env.DB.prepare(
      `SELECT id, url, ${tsCol} AS ts FROM ${table}
       WHERE archived_at IS NULL AND archive_attempts < ?1
       ORDER BY archive_attempts ASC, ${tsCol} ASC LIMIT ?2`,
    )
      .bind(MAX_ARCHIVE_ATTEMPTS, BACKFILL_BATCH)
      .all<{ id: string; url: string; ts: number }>()

    for (const row of results ?? []) {
      const at = await archivePage(env, row.id, row.url, row.ts, { wayback: true })
      // COALESCE keeps archived_at null on a failure; attempts always ticks, so
      // a hopeless page drops out of the query after MAX_ARCHIVE_ATTEMPTS.
      await env.DB.prepare(
        `UPDATE ${table} SET archived_at = COALESCE(?2, archived_at),
           archive_attempts = archive_attempts + 1 WHERE id = ?1`,
      )
        .bind(row.id, at)
        .run()
      if (at) result.archived++
      else result.failed++
    }
  }

  for (const table of ['articles', 'links'] as const) {
    const row = await env.DB.prepare(
      `SELECT COUNT(*) AS n FROM ${table} WHERE archived_at IS NULL AND archive_attempts < ?1`,
    )
      .bind(MAX_ARCHIVE_ATTEMPTS)
      .first<{ n: number }>()
    result.remaining += row?.n ?? 0
  }

  return result
}

// --- Serving -----------------------------------------------------------------

/**
 * GET /archive/<id>: the stored copy, annotated (annotate.ts). Returns null
 * when there is no copy (the route turns that into a 404).
 */
export async function serveArchive(env: Env, id: string): Promise<Response | null> {
  const obj = await env.IMAGES.get(archiveKey(id))
  if (!obj) return null
  const html = await obj.text()
  const url = obj.customMetadata?.['x-archive-url'] ?? null
  const savedAt = Number(obj.customMetadata?.['x-archive-saved'] ?? 0)
  const offset = Number(env.TZ_OFFSET_SECONDS) || 0
  return new Response(annotateHtml(html, url, savedAt, offset), {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cache-control': CACHE_CONTROL,
    },
  })
}
