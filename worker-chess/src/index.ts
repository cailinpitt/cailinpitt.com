// Chess API for cailinpitt.com.
//
//  scheduled (hourly): pull recent Chess.com archives into D1 (sync.ts).
//  fetch: per-day rollups for /timeline, plus the /chess page's stats and
//         game log — all from D1, behind the edge cache.

import { sync } from './sync'
import { DAY_PAGE, GAME_PAGE, decodeCursor, fetchDay, fetchDays, fetchGames, fetchStats } from './store'
import { instrument, noteError, type CronSummary } from '../../shared/telemetry'

const EDGE_TTL = 300
const LIVE_TTL = { browser: 60, edge: EDGE_TTL }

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
    'access-control-allow-methods': 'GET, OPTIONS',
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

const DATE = /^\d{4}-\d{2}-\d{2}$/

export default instrument<Env>('chess', {
  async scheduled(_controller, env): Promise<CronSummary> {
    const result = await sync(env)
    console.log(JSON.stringify({ level: 'info', sync: result }))
    return { ...result }
  },

  async fetch(request, env, ctx): Promise<Response> {
    const url = new URL(request.url)
    const cors = corsHeaders(request, env)
    if (request.method === 'OPTIONS') return new Response(null, { headers: cors })

    try {
      if (url.pathname === '/days') {
        const date = url.searchParams.get('date')
        const before = url.searchParams.get('before')
        if ((date && !DATE.test(date)) || (before && !DATE.test(before))) {
          return new Response('Bad date', { status: 400, headers: cors })
        }
        if (date) {
          return cached(url, 'on', ctx, cors, async () =>
            json({ days: await fetchDay(env.DB, date) }, LIVE_TTL),
          )
        }
        const limit = Number(url.searchParams.get('limit')) || DAY_PAGE
        return cached(url, 'days', ctx, cors, async () =>
          json(await fetchDays(env.DB, before, Math.trunc(limit)), LIVE_TTL),
        )
      }

      if (url.pathname === '/stats') {
        return cached(url, 'stats', ctx, cors, async () =>
          json(await fetchStats(env.DB), LIVE_TTL),
        )
      }

      if (url.pathname === '/games') {
        const cursor = url.searchParams.get('before')
        if (cursor && !decodeCursor(cursor)) {
          return new Response('Bad cursor', { status: 400, headers: cors })
        }
        const limit = Number(url.searchParams.get('limit')) || GAME_PAGE
        return cached(url, 'games', ctx, cors, async () =>
          json(await fetchGames(env.DB, cursor, Math.trunc(limit)), LIVE_TTL),
        )
      }

      if (url.pathname === '/') {
        return new Response(null, {
          status: 302,
          headers: { location: 'https://cailinpitt.com/chess', ...cors },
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
