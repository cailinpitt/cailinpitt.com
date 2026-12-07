// Reading API for cailinpitt.com/reading.
//
//  scheduled (hourly): pull the hardcover.app library and mirror new cover art
//    to R2, rewriting D1 only when the library actually changed (see sync.ts),
//    then re-enrich and check a few saved urls for rot (enrich.ts, rot.ts).
//  fetch: serve the bundle from D1 behind the edge cache, and manage articles
//    at /ingest (POST save, PATCH note, DELETE remove). No KV — see store.ts.

import { archiveAndMark, backfillArchive, serveArchive } from './archive'
import { annotateArticle, deleteArticle, ingestArticle, resolveId } from './articles'
import { reenrich } from './enrich'
import { annotateLink, deleteLink, ingestLink } from './links'
import { checkRot, requestSnapshot } from './rot'
import { findKind, moveRow, type Kind } from './saved'
import {
  ARTICLE_PAGE,
  BOOK_PAGE,
  buildBundle,
  buildNow,
  buildSavedStats,
  fetchArticles,
  fetchArticlesBetween,
  fetchBooksOnDate,
  fetchFinishedBooks,
  fetchLinks,
  fetchLinksBetween,
  LINK_PAGE,
  type SavedFilter,
} from './store'
import { syncBooks } from './sync'
import { renderText } from './text'
import { errorText, instrument, noteError, type CronSummary } from '../../shared/telemetry'

/** Edge-cache lifetime. The underlying data changes daily, or when you save one. */
const EDGE_TTL = 300

// Split from one TTL into two: max-age is what a person will wait for a fresh
// page, s-maxage is what bounds D1 load per colo per window — they don't need
// to match. stale-while-revalidate serves instantly while refreshing behind it.
const LIVE_TTL = { browser: 60, edge: EDGE_TTL }

/** /stats reads every row, so it's held longer; a new save shows up within the hour. */
const STATS_TTL = { browser: 600, edge: 3600 }

/** Where a browser landing on the API gets sent. */
const SITE_READING = 'https://cailinpitt.com/reading'

/** Constant-time compare, so /sync's token can't be recovered by timing. */
function secretEquals(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let diff = 0
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return diff === 0
}

function authorized(request: Request, secret: string | undefined): boolean {
  const header = request.headers.get('authorization') ?? ''
  const token = header.replace(/^Bearer\s+/i, '')
  return Boolean(secret) && Boolean(token) && secretEquals(token, secret as string)
}

// /ingest is callable from any origin, unlike the read endpoints: the
// bookmarklet runs in whatever page is open, so an allowlist can't work. The
// bearer token is the boundary — worst case a leaked one adds an article.
const INGEST_CORS: Record<string, string> = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, PATCH, DELETE, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type',
  'access-control-max-age': '86400',
}

// The iOS Shortcut's "Get URLs from Input" produces a list, serialized as
// `{"url": ["https://…"]}` rather than a bare string — coerce rather than
// making every caller add a "Get Item from List" step.
function asText(value: unknown): string | null {
  if (typeof value === 'string') return value.trim() || null
  if (Array.isArray(value)) {
    const first = value.find((v) => typeof v === 'string' && v.trim())
    return typeof first === 'string' ? first.trim() : null
  }
  return null
}

/** ?q= and ?site= on /articles and /links. */
const filterFrom = (url: URL): SavedFilter => ({
  q: url.searchParams.get('q'),
  site: url.searchParams.get('site'),
})

/** The local calendar year, for the "this year" counts. */
function localYear(offsetSeconds: number): number {
  return new Date((Date.now() / 1000 + offsetSeconds) * 1000).getUTCFullYear()
}

// Any loopback port, so a dev server on a different port still works. This
// data is already public, so the allowlist is about not being a free CORS
// backend for other origins, not guarding secrets.
const LOOPBACK = /^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d{1,5})?$/

function corsHeaders(request: Request, env: Env): Record<string, string> {
  const allowed = env.ALLOWED_ORIGIN.split(',').map((o) => o.trim())
  const origin = request.headers.get('origin') ?? ''
  const ok = allowed.includes(origin) || LOOPBACK.test(origin)
  return {
    'access-control-allow-origin': ok ? origin : allowed[0],
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    vary: 'origin',
  }
}

// Omits CORS deliberately: it varies by Origin and is applied by withCors()
// after the cache, so a cached entry stays origin-independent.
function json(body: unknown, ttl: { browser: number; edge: number }): Response {
  return new Response(JSON.stringify(body), {
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control':
        `public, max-age=${ttl.browser}, s-maxage=${ttl.edge}` +
        `, stale-while-revalidate=${ttl.edge}`,
    },
  })
}

// Deliberately narrow: anything not clearly a CLI fetcher gets the normal redirect.
const CLI_AGENT = /^(curl|wget|httpie|HTTPie|xh|powershell|fetch)\b/i

function wantsText(request: Request, url: URL): boolean {
  if (url.searchParams.has('format') || url.searchParams.has('json')) return false
  const ua = request.headers.get('user-agent') ?? ''
  return CLI_AGENT.test(ua)
}

/** Like json(): omits CORS so the cached entry stays origin-independent. */
function textResponse(body: string): Response {
  return new Response(body, {
    headers: {
      'content-type': 'text/plain; charset=utf-8',
      'cache-control': `public, max-age=${EDGE_TTL}`,
    },
  })
}

/** For the mutating endpoints: never cached, CORS applied directly. */
function jsonNoStore(body: unknown, status: number, cors: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'cache-control': 'no-store',
      ...cors,
    },
  })
}

function withCors(res: Response, cors: Record<string, string>): Response {
  const out = new Response(res.body, res)
  for (const [k, v] of Object.entries(cors)) out.headers.set(k, v)
  return out
}

// Variant folded into the URL so one path can safely produce more than one body.
const cacheKey = (url: URL, variant: string): Request => {
  const key = new URL(url.toString())
  key.searchParams.set('__variant', variant)
  return new Request(key.toString(), { method: 'GET' })
}

/** Serve `build()` through the edge cache, adding this request's CORS on the way out. */
async function cached(
  url: URL,
  variant: string,
  ctx: ExecutionContext,
  cors: Record<string, string>,
  build: () => Promise<Response>,
): Promise<Response> {
  const key = cacheKey(url, variant)
  const hit = await caches.default.match(key)
  if (hit) return withCors(hit, cors)

  const fresh = await build()
  // Only success is worth storing; errors should retry immediately.
  if (fresh.status === 200) ctx.waitUntil(caches.default.put(key, fresh.clone()))
  return withCors(fresh, cors)
}

// One cron (account is at the 5-trigger free limit): the book sync and the
// article re-enrichment run in parallel and share the ~50-subrequest budget.
// The rot check runs after re-enrichment, which is usually a no-op, so the two
// don't both spend their full budget at once. Independent — one failing
// doesn't stop the others. Each part's result lands in the telemetry summary
// under its own prefix; a failed part marks the run partial.
async function hourly(env: Env): Promise<CronSummary> {
  const summary: CronSummary = {}
  const warnings: string[] = []

  const [sync, enrich] = await Promise.allSettled([
    syncBooks(env),
    reenrich(env).finally(async () => {
      try {
        const rot = await checkRot(env)
        console.log(JSON.stringify({ level: 'info', rot }))
        Object.assign(summary, prefixed('rot', rot))
      } catch (err) {
        console.log(JSON.stringify({ level: 'error', stage: 'rot', error: String(err) }))
        warnings.push(`rot: ${errorText(err)}`)
      }
    }),
  ])

  if (sync.status === 'fulfilled') {
    console.log(JSON.stringify({ level: 'info', sync: sync.value }))
    Object.assign(summary, prefixed('sync', sync.value))
  } else {
    console.log(JSON.stringify({ level: 'error', stage: 'sync', error: String(sync.reason) }))
    warnings.push(`sync: ${errorText(sync.reason)}`)
  }

  if (enrich.status === 'fulfilled') {
    console.log(JSON.stringify({ level: 'info', enrich: enrich.value }))
    Object.assign(summary, prefixed('enrich', enrich.value))
  } else {
    console.log(JSON.stringify({ level: 'error', stage: 'enrich', error: String(enrich.reason) }))
    warnings.push(`enrich: ${errorText(enrich.reason)}`)
  }

  if (warnings.length) summary.warning = warnings.join('; ')
  return summary
}

/** `{books: 3}` → `{sync_books: 3}`, so the three parts' counts don't collide. */
const prefixed = (prefix: string, result: object): CronSummary =>
  Object.fromEntries(Object.entries(result).map(([k, v]) => [`${prefix}_${k}`, v]))

export default instrument<Env>('reading', {
  scheduled: (_controller, env) => hourly(env),

  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url)
    const cors = url.pathname === '/ingest' ? INGEST_CORS : corsHeaders(request, env)
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors })

    try {
      // curl → terminal view, checked before the browser redirect below.
      if ((url.pathname === '/' || url.pathname === '/reading') && wantsText(request, url)) {
        const offset = Number(env.TZ_OFFSET_SECONDS) || 0
        return cached(url, 'text', ctx, cors, async () =>
          textResponse(
            renderText(await buildBundle(env.DB, localYear(offset)), {
              // ?T disables color, matching wttr.in's convention.
              color: !url.searchParams.has('T'),
              offset,
              year: localYear(offset),
            }),
          ),
        )
      }

      // One path, three verbs, keyed by url (or id): POST save, PATCH note, DELETE drop.
      if (url.pathname === '/ingest') {
        if (!authorized(request, env.INGEST_TOKEN)) {
          return new Response('Unauthorized', { status: 401, headers: cors })
        }

        const payload = (await request.json().catch(() => null)) as {
          url?: unknown
          id?: unknown
          note?: unknown
          append?: unknown
          kind?: unknown
        } | null
        const target = asText(payload?.url)
        const givenId = asText(payload?.id)
        const note = asText(payload?.note)
        const append = payload?.append === true
        // "link" or "article"; null when the caller didn't say (PATCH/DELETE then
        // act on whichever table holds the row).
        const kindRaw = asText(payload?.kind)?.toLowerCase()
        const kind: Kind | null = kindRaw === 'link' ? 'link' : kindRaw === 'article' ? 'article' : null

        if (request.method === 'POST') {
          if (!target) {
            return jsonNoStore(
              { error: 'expected a JSON body with a "url" string', received: payload?.url ?? null },
              400,
              cors,
            )
          }
          const result =
            kind === 'link'
              ? await ingestLink(env, { url: target, note })
              : await ingestArticle(env, { url: target, note })
          if (!result) return jsonNoStore({ error: `not a usable url: ${target}` }, 400, cors)
          // A snapshot from the day it was saved, for when the page later disappears.
          if (result.stored && !result.moved) ctx.waitUntil(requestSnapshot(result.url))
          // A first-party copy in R2, for when the page disappears and Wayback has
          // none. Skips itself when the row already has a copy (a re-save or a
          // move), so it costs a fetch only for genuinely new pages.
          if (result.stored) {
            const table = kind === 'link' ? 'links' : 'articles'
            const savedAt = result.savedAt ?? Math.floor(Date.now() / 1000)
            ctx.waitUntil(archiveAndMark(env, table, result.id, result.url, savedAt))
          }
          console.log(JSON.stringify({ level: 'info', ingest: { kind: kind ?? 'article', ...result } }))
          return jsonNoStore(result, 200, cors)
        }

        if (request.method === 'PATCH' || request.method === 'DELETE') {
          const id = await resolveId({ url: target, id: givenId })
          if (!id) {
            return jsonNoStore({ error: 'expected a JSON body with "url" or "id"' }, 400, cors)
          }

          if (request.method === 'DELETE') {
            const where = kind ?? (await findKind(env, id))
            const removed =
              where === 'link'
                ? await deleteLink(env, id)
                : where === 'article'
                  ? await deleteArticle(env, id)
                  : false
            console.log(JSON.stringify({ level: 'info', delete: { id, kind: where, removed } }))
            return removed
              ? jsonNoStore({ id, deleted: true }, 200, cors)
              : jsonNoStore({ id, error: 'no such article or link' }, 404, cors)
          }

          // PATCH with a kind moves the row to that table (no-op if already there);
          // a note in the same body is applied after the move.
          if (kind) {
            const moved = await moveRow(env, id, kind)
            if (!moved) return jsonNoStore({ id, error: 'no such article or link' }, 404, cors)
            if (note !== null) {
              if (kind === 'link') await annotateLink(env, id, note, append)
              else await annotateArticle(env, id, note, append)
            }
            console.log(JSON.stringify({ level: 'info', move: moved }))
            return jsonNoStore(
              { id, kind: moved.kind, moved: moved.moved, ...(note !== null ? { noted: true } : {}) },
              200,
              cors,
            )
          }

          // PATCH without a kind: annotate wherever the row lives.
          const where = await findKind(env, id)
          const updated =
            where === 'link'
              ? await annotateLink(env, id, note, append)
              : where === 'article'
                ? await annotateArticle(env, id, note, append)
                : null
          return updated
            ? jsonNoStore(updated, 200, cors)
            : jsonNoStore({ id, error: 'no such article or link' }, 404, cors)
        }

        return new Response('Method not allowed', { status: 405, headers: cors })
      }

      // Runs the sync on demand — for the cover backfill (see MIRROR_BUDGET)
      // and to pick up a finished book without waiting for the cron.
      if (url.pathname === '/sync') {
        if (request.method !== 'POST') {
          return new Response('Method not allowed', { status: 405, headers: cors })
        }
        if (!authorized(request, env.ADMIN_TOKEN)) {
          return new Response('Unauthorized', { status: 401, headers: cors })
        }
        // Reported to the caller, not just the log — this route is authenticated
        // and failures (schema not applied, missing token) are worth seeing now.
        let body: string
        let status = 200
        try {
          const result = await syncBooks(env)
          console.log(JSON.stringify({ level: 'info', sync: result }))
          body = JSON.stringify(result)
        } catch (err) {
          console.log(JSON.stringify({ level: 'error', stage: 'sync', error: String(err) }))
          body = JSON.stringify({ error: String(err) })
          status = 500
        }
        return withCors(
          new Response(body, {
            status,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          }),
          cors,
        )
      }

      // One pass of the first-party archive backfill (src/archive.ts) —
      // scripts/reading-archive.mjs loops it until the archive is caught up.
      if (url.pathname === '/archive') {
        if (request.method !== 'POST') {
          return new Response('Method not allowed', { status: 405, headers: cors })
        }
        if (!authorized(request, env.ADMIN_TOKEN)) {
          return new Response('Unauthorized', { status: 401, headers: cors })
        }
        let body: string
        let status = 200
        try {
          const result = await backfillArchive(env)
          console.log(JSON.stringify({ level: 'info', archive: result }))
          body = JSON.stringify(result)
        } catch (err) {
          console.log(JSON.stringify({ level: 'error', stage: 'archive', error: String(err) }))
          body = JSON.stringify({ error: String(err) })
          status = 500
        }
        return withCors(
          new Response(body, {
            status,
            headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' },
          }),
          cors,
        )
      }

      if (url.pathname === '/reading.json') {
        return cached(url, 'bundle', ctx, cors, async () =>
          json(await buildBundle(env.DB, localYear(Number(env.TZ_OFFSET_SECONDS) || 0)), LIVE_TTL),
        )
      }

      // Small payload for the homepage strip — see buildNow().
      if (url.pathname === '/now.json') {
        return cached(url, 'now', ctx, cors, async () => json(await buildNow(env.DB, Number(env.TZ_OFFSET_SECONDS) || 0), LIVE_TTL))
      }

      if (url.pathname === '/books') {
        const date = url.searchParams.get('date')
        if (date) {
          if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return new Response('Bad date', { status: 400, headers: cors })
          return cached(url, 'books-on', ctx, cors, async () =>
            json({ books: await fetchBooksOnDate(env.DB, date) }, LIVE_TTL),
          )
        }
        return cached(url, 'books', ctx, cors, async () => {
          const cursor = url.searchParams.get('cursor')
          const limit = Number(url.searchParams.get('limit')) || BOOK_PAGE
          return json(await fetchFinishedBooks(env.DB, cursor, limit), LIVE_TTL)
        })
      }

      if (url.pathname === '/articles') {
        if (url.searchParams.has('from') && url.searchParams.has('to')) {
          const from = Number(url.searchParams.get('from'))
          const to = Number(url.searchParams.get('to'))
          if (!Number.isFinite(from) || !Number.isFinite(to)) {
            return new Response('Bad range', { status: 400, headers: cors })
          }
          return cached(url, 'articles-between', ctx, cors, async () =>
            json({ articles: await fetchArticlesBetween(env.DB, from, to) }, LIVE_TTL),
          )
        }
        return cached(url, 'articles', ctx, cors, async () => {
          const cursor = url.searchParams.get('cursor')
          const limit = Number(url.searchParams.get('limit')) || ARTICLE_PAGE
          return json(await fetchArticles(env.DB, cursor, limit, filterFrom(url)), LIVE_TTL)
        })
      }

      if (url.pathname === '/links') {
        if (url.searchParams.has('from') && url.searchParams.has('to')) {
          const from = Number(url.searchParams.get('from'))
          const to = Number(url.searchParams.get('to'))
          if (!Number.isFinite(from) || !Number.isFinite(to)) {
            return new Response('Bad range', { status: 400, headers: cors })
          }
          return cached(url, 'links-between', ctx, cors, async () =>
            json({ links: await fetchLinksBetween(env.DB, from, to) }, LIVE_TTL),
          )
        }
        return cached(url, 'links', ctx, cors, async () => {
          const cursor = url.searchParams.get('cursor')
          const limit = Number(url.searchParams.get('limit')) || LINK_PAGE
          return json(await fetchLinks(env.DB, cursor, limit, filterFrom(url)), LIVE_TTL)
        })
      }

      if (url.pathname === '/stats') {
        const kind = url.searchParams.get('kind')
        if (kind !== 'articles' && kind !== 'links') {
          return new Response('Expected ?kind=articles or ?kind=links', { status: 400, headers: cors })
        }
        const offset = Number(env.TZ_OFFSET_SECONDS) || 0
        return cached(url, 'stats', ctx, cors, async () =>
          json(await buildSavedStats(env.DB, kind, offset, localYear(offset)), STATS_TTL),
        )
      }

      // The first-party copy of a saved page (src/archive.ts). Served even when
      // the row is gone — the R2 object carries the url and save date, so a
      // deleted article's copy still resolves. No edge cache: the body is
      // annotated per request (banner date) and the objects are immutable.
      const archiveId = url.pathname.match(/^\/archive\/([a-f0-9]{16})$/)?.[1]
      if (archiveId) {
        if (request.method !== 'GET') {
          return new Response('Method not allowed', { status: 405, headers: cors })
        }
        const res = await serveArchive(env, archiveId)
        return res ?? new Response('Not found', { status: 404, headers: cors })
      }

      // 302 + no-store: this response is User-Agent dependent (terminal view
      // shares the path), so a cached redirect could break `curl` for this URL.
      if (url.pathname === '/' || url.pathname === '/reading') {
        return new Response(null, {
          status: 302,
          headers: { location: SITE_READING, 'cache-control': 'no-store', ...cors },
        })
      }

      return new Response('Not found', { status: 404, headers: cors })
    } catch (err) {
      console.log(JSON.stringify({ level: 'error', route: url.pathname, error: String(err) }))
      noteError(request, err)
      return new Response('Internal error', { status: 500, headers: cors })
    }
  },
})
