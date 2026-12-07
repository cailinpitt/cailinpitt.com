import { afterEach, describe, expect, it, vi } from 'vitest'
import { clientOf, instrument, notFoundSource, noteError, routeOf } from '../shared/telemetry'

describe('routeOf', () => {
  it('folds ids, years and period keys', () => {
    expect(routeOf('/p/w/2026-W48.json')).toBe('/p/w/:id.json')
    expect(routeOf('/2025.json')).toBe('/:id.json')
    expect(routeOf('/notes/3fa9c2')).toBe('/notes/:id')
    expect(routeOf('/archive/0123456789abcdef')).toBe('/archive/:id')
  })

  it('keeps fixed routes', () => {
    expect(routeOf('/now.json')).toBe('/now.json')
    expect(routeOf('/notes/tag/cooking.json')).toBe('/notes/tag/cooking.json')
    expect(routeOf('/')).toBe('/')
  })
})

describe('clientOf', () => {
  it('sorts user agents', () => {
    expect(clientOf(null)).toBe('none')
    expect(clientOf('curl/8.7.1')).toBe('cli')
    expect(clientOf('Mozilla/5.0 (compatible; Googlebot/2.1)')).toBe('bot')
    expect(clientOf('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Safari/604.1')).toBe(
      'browser',
    )
  })
})

describe('notFoundSource', () => {
  it('keeps the user agent and the referring page, without its query', () => {
    const h = new Headers({ 'user-agent': 'Mozilla/5.0 zgrab/0.x', referer: 'https://example.com/post/1?utm_source=x#top' })
    expect(notFoundSource(h)).toEqual({ ua: 'Mozilla/5.0 zgrab/0.x', referer: 'example.com/post/1' })
  })

  it('leaves out what is missing or malformed', () => {
    expect(notFoundSource(new Headers())).toEqual({})
    expect(notFoundSource(new Headers({ referer: 'not a url' }))).toEqual({})
  })
})

describe('instrument', () => {
  // What a Worker's fetch receives; a test-built Request lacks the edge's cf fields.
  const req = (url: string, init?: RequestInit) =>
    new Request(url, init) as unknown as Request<unknown, IncomingRequestCfProperties>
  const creds = JSON.stringify({ lokiUrl: 'https://loki.test/', user: '1', apiKey: 'k' })

  const harness = () => {
    const pushed: { stream: Record<string, string>; line: Record<string, unknown> }[] = []
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        const body = JSON.parse(String(init.body))
        for (const s of body.streams) pushed.push({ stream: s.stream, line: JSON.parse(s.values[0][1]) })
        return new Response(null, { status: 204 })
      }),
    )
    const waits: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p) } as unknown as ExecutionContext
    return { pushed, ctx, settle: () => Promise.all(waits) }
  }

  afterEach(() => vi.unstubAllGlobals())

  it('reports a request, with a noted error', async () => {
    const { pushed, ctx, settle } = harness()
    const worker = instrument<{ GRAFANA_LOKI: string }>('notes', {
      async fetch(request) {
        noteError(request, new Error('D1 down\nstack…'))
        return new Response('Internal error', { status: 500 })
      },
    })
    const res = await worker.fetch!(
      req('https://notes.cailinpitt.com/notes/abc123', { headers: { 'user-agent': 'curl/8' } }),
      { GRAFANA_LOKI: creds },
      ctx,
    )
    await settle()
    expect(res.status).toBe(500)
    expect(pushed).toHaveLength(1)
    expect(pushed[0].stream).toEqual({ job: 'cailinpitt', worker: 'notes', kind: 'request' })
    expect(pushed[0].line).toMatchObject({
      method: 'GET',
      route: '/notes/:id',
      path: '/notes/abc123',
      status: 500,
      client: 'cli',
      error: 'D1 down',
    })
  })

  it('adds the source of a 404, and not of other responses', async () => {
    const { pushed, ctx, settle } = harness()
    const worker = instrument<{ GRAFANA_LOKI: string }>('listening', {
      fetch: async (request) => new Response(null, { status: new URL(request.url).pathname === '/ok' ? 200 : 404 }),
    })
    const headers = { 'user-agent': 'curl/8', referer: 'https://cailinpitt.com/blog/x' }
    await worker.fetch!(req('https://x.test/wp-login.php', { headers }), { GRAFANA_LOKI: creds }, ctx)
    await worker.fetch!(req('https://x.test/ok', { headers }), { GRAFANA_LOKI: creds }, ctx)
    await settle()
    expect(pushed[0].line).toMatchObject({ route: '(not found)', path: '/wp-login.php', ua: 'curl/8', referer: 'cailinpitt.com/blog/x' })
    expect(pushed[1].line).not.toHaveProperty('ua')
    expect(pushed[1].line).not.toHaveProperty('referer')
  })

  it('skips CORS preflights and does nothing without credentials', async () => {
    const { pushed, ctx, settle } = harness()
    const worker = instrument<{ GRAFANA_LOKI?: string }>('notes', {
      fetch: async () => new Response(null, { status: 204 }),
    })
    await worker.fetch!(req('https://x.test/a', { method: 'OPTIONS' }), { GRAFANA_LOKI: creds }, ctx)
    await worker.fetch!(req('https://x.test/a'), {}, ctx)
    await settle()
    expect(pushed).toHaveLength(0)
  })

  it('reports cron outcomes: ok, partial and error', async () => {
    const { pushed, ctx } = harness()
    const env = { GRAFANA_LOKI: creds }
    const controller = { cron: '0 * * * *', scheduledTime: 0 } as ScheduledController
    const run = (scheduled: () => Promise<Record<string, unknown>>) =>
      instrument<typeof env>('reading', { fetch: async () => new Response(), scheduled }).scheduled!(
        controller,
        env,
        ctx,
      )

    vi.spyOn(console, 'log').mockImplementation(() => {})
    await run(async () => ({ added: 2 }))
    await run(async () => ({ added: 0, warning: 'rot: timeout' }))
    await run(async () => {
      throw new Error('hardcover 503')
    })

    expect(pushed.map((p) => p.stream.kind)).toEqual(['cron', 'cron', 'cron'])
    expect(pushed[0].line).toMatchObject({ outcome: 'ok', added: 2, cron: '0 * * * *' })
    expect(pushed[1].line).toMatchObject({ outcome: 'partial', warning: 'rot: timeout' })
    expect(pushed[2].line).toMatchObject({ outcome: 'error', error: 'hardcover 503' })
  })
})
