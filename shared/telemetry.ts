// Telemetry for the "cailinpitt.com — health" Grafana dashboard (docs/MONITORING.md).
//
// Every request and every cron run pushes one JSON line to Grafana Cloud Loki,
// under {job="cailinpitt", worker="<name>", kind="request" | "cron"}. The
// dashboard is LogQL over those lines; there's no exporter.
//
// Credentials are the GRAFANA_LOKI secret, JSON shaped like
//   {"lokiUrl": "https://logs-prod-XXX.grafana.net", "user": "<id>", "apiKey": "<token>"}
// Unset → telemetry is a no-op. A push that fails is logged and dropped; it never
// changes a response or a run.
//
// Shared by every worker-*/: each imports it as ../../shared/telemetry and
// wrangler bundles it in. It imports nothing, so it needs no package of its own.
// A change here redeploys every Worker (deploy-workers.yml).

type Fields = Record<string, unknown>

/** What a cron run reports. `warning` (non-empty) marks the run `partial`. */
export type CronSummary = Fields & { warning?: string }

interface Creds {
  lokiUrl: string
  user: string
  apiKey: string
}

interface Handler<E> {
  fetch(request: Request, env: E, ctx: ExecutionContext): Promise<Response>
  scheduled?(controller: ScheduledController, env: E, ctx: ExecutionContext): Promise<CronSummary>
}

const PUSH_TIMEOUT_MS = 5000

/** First line of an error, capped — enough to group by, never a stack. */
export const errorText = (err: unknown): string =>
  String(err instanceof Error ? err.message : err)
    .split('\n')[0]
    .slice(0, 300)

// A handler that catches its own error and answers 500 notes it here, so the
// request event can say why without the handler having to rethrow.
const noted = new WeakMap<Request, string>()

/** Attach an error to this request's telemetry event. */
export const noteError = (request: Request, err: unknown): void => {
  noted.set(request, errorText(err))
}

const parseCreds = (raw: unknown): Creds | null => {
  if (typeof raw !== 'string' || !raw) return null
  try {
    const c = JSON.parse(raw) as Partial<Creds>
    return c.lokiUrl && c.user && c.apiKey ? (c as Creds) : null
  } catch {
    return null
  }
}

/** Push one event. Resolves either way. */
export async function push(env: unknown, worker: string, kind: string, fields: Fields): Promise<void> {
  const creds = parseCreds((env as { GRAFANA_LOKI?: unknown }).GRAFANA_LOKI)
  if (!creds) return
  const now = Date.now()
  const line = JSON.stringify({ ts: now, ...fields })
  const body = {
    streams: [{ stream: { job: 'cailinpitt', worker, kind }, values: [[`${now}000000`, line]] }],
  }
  try {
    const res = await fetch(`${creds.lokiUrl.replace(/\/+$/, '')}/loki/api/v1/push`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Basic ${btoa(`${creds.user}:${creds.apiKey}`)}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    })
    if (!res.ok) console.log(JSON.stringify({ level: 'warn', stage: 'telemetry', status: res.status }))
  } catch (err) {
    console.log(JSON.stringify({ level: 'warn', stage: 'telemetry', error: errorText(err) }))
  }
}

/**
 * A path as a route template, so the dashboard groups `/p/w/2026-W48.json` with
 * every other week. A segment with a digit in it is an id, year or period key.
 */
export const routeOf = (pathname: string): string =>
  pathname
    .split('/')
    .map((seg) => (/\d/.test(seg) ? `:id${seg.endsWith('.json') ? '.json' : ''}` : seg))
    .join('/')
    .slice(0, 80) || '/'

const CLI = /^(curl|wget|httpie|xh|python-requests|python-urllib|go-http-client|node|undici|axios)\b/i
const BOT = /bot|crawl|spider|slurp|preview|fetch|monitor|scan|headless|lighthouse/i

/** Coarse client kind, from the user agent: `browser`, `cli` (the text endpoints), `bot` or `none`. */
export const clientOf = (ua: string | null): string => {
  if (!ua) return 'none'
  if (CLI.test(ua)) return 'cli'
  if (BOT.test(ua)) return 'bot'
  return 'browser'
}

/** The user agent and referring page of a 404, trimmed; absent ones left out. */
export function notFoundSource(headers: Headers): Fields {
  const ua = headers.get('user-agent')
  let referer: string | undefined
  try {
    const r = new URL(headers.get('referer') ?? '')
    referer = (r.host + r.pathname).slice(0, 200)
  } catch {
    // No referer, or not a URL.
  }
  return { ...(ua && { ua: ua.slice(0, 200) }), ...(referer && { referer }) }
}

/**
 * Wrap a Worker's handlers so each request and each cron run reports one event.
 * `scheduled` returns its summary instead of logging it; a throw is an `error` run.
 * CORS preflights aren't reported: they'd double every cross-origin call.
 */
export function instrument<E>(worker: string, handler: Handler<E>): ExportedHandler<E> {
  const out: ExportedHandler<E> = {
    async fetch(request, env, ctx) {
      if (request.method === 'OPTIONS') return handler.fetch(request, env, ctx)
      const started = Date.now()
      let status = 500
      let thrown: string | undefined
      try {
        const res = await handler.fetch(request, env, ctx)
        status = res.status
        return res
      } catch (err) {
        thrown = errorText(err)
        throw err
      } finally {
        const url = new URL(request.url)
        const route = status === 404 ? '(not found)' : routeOf(url.pathname)
        const error = thrown ?? noted.get(request)
        ctx.waitUntil(
          push(env, worker, 'request', {
            method: request.method,
            host: url.hostname,
            route,
            // The raw path only where it says something the route doesn't.
            ...((status === 404 || status >= 500) && { path: url.pathname.slice(0, 200) }),
            // On a 404, who asked and from where: a scanner's user agent, or the
            // page holding a broken link (query string dropped).
            ...(status === 404 && notFoundSource(request.headers)),
            status,
            duration_ms: Date.now() - started,
            client: clientOf(request.headers.get('user-agent')),
            country: (request.cf as { country?: string } | undefined)?.country ?? null,
            ...(error && { error }),
          }),
        )
      }
    },
  }

  const scheduled = handler.scheduled
  if (scheduled) {
    out.scheduled = async (controller, env, ctx) => {
      const started = Date.now()
      let fields: Fields
      try {
        const summary = await scheduled(controller, env, ctx)
        fields = { outcome: summary.warning ? 'partial' : 'ok', ...summary }
      } catch (err) {
        console.log(JSON.stringify({ level: 'error', stage: 'cron', error: String(err) }))
        fields = { outcome: 'error', error: errorText(err) }
      }
      await push(env, worker, 'cron', {
        ...fields,
        cron: controller.cron,
        duration_ms: Date.now() - started,
      })
    }
  }
  return out
}
