#!/usr/bin/env node
// Builds the "cailinpitt.com — health" Grafana dashboard: LogQL over the events
// the Workers and the GitHub workflows push to Loki (docs/MONITORING.md).
//
// Publish (needs a Grafana service-account token with the Editor role):
//
//   node scripts/grafana-dashboard.mjs \
//     | jq '{dashboard: ., folderUid: "cailinpitt", overwrite: true}' \
//     | curl -sS -X POST -H "Authorization: Bearer $(cat ~/.config/grafana-mcp/token)" \
//         -H 'Content-Type: application/json' --data-binary @- \
//         https://cailin.grafana.net/api/dashboards/db
//
// This script is the source of truth: edit here, not in the UI, since
// publishing overwrites the dashboard.

const DS = { type: 'loki', uid: 'grafanacloud-logs' }
const UID = 'cailinpitt-health'

// The worker picker applies to request and cron panels. Workflow events have no
// worker label, so their selector leaves it out.
const W = 'worker=~"${worker:regex}"'
const req = (filter = '') => `{job="cailinpitt", kind="request", ${W}} | json${filter}`
const cron = (filter = '') => `{job="cailinpitt", kind="cron", ${W}} | json${filter}`
const cronOf = (worker, filter = '') => `{job="cailinpitt", kind="cron", worker="${worker}"} | json${filter}`
const wf = (filter = '') => `{job="cailinpitt", kind="workflow"} | json${filter}`

const WORKERS = ['comments', 'guestbook', 'listening', 'moving', 'notes', 'photos', 'reading', 'watching']

// ---------------------------------------------------------------- layout

const panels = []
let nextId = 1
let x = 0
let y = 0
let rowH = 0

const place = (panel, w, h) => {
  if (x + w > 24) {
    x = 0
    y += rowH
    rowH = 0
  }
  panels.push({ ...panel, id: nextId++, gridPos: { h, w, x, y } })
  x += w
  rowH = Math.max(rowH, h)
}

const row = (title) => {
  if (x > 0) {
    y += rowH
    x = 0
    rowH = 0
  }
  panels.push({ type: 'row', title, id: nextId++, collapsed: false, panels: [], gridPos: { h: 1, w: 24, x: 0, y } })
  y += 1
}

// ---------------------------------------------------------------- panel kinds

const target = (expr, { legend, instant = false, ref = 'A' } = {}) => ({
  datasource: DS,
  expr,
  refId: ref,
  queryType: instant ? 'instant' : 'range',
  ...(legend && { legendFormat: legend }),
})

const targets = (list, opts = {}) =>
  list.map(([expr, legend], i) => target(expr, { ...opts, legend, ref: String.fromCharCode(65 + i) }))

const steps = (...pairs) => ({
  mode: 'absolute',
  steps: pairs.map(([color, value]) => (value == null ? { color, value: null } : { color, value })),
})

const GOOD_IS_ZERO = steps(['green'], ['orange', 1], ['red', 5])

/** One number for the selected range. */
const stat = (title, expr, { description, unit = 'none', thresholds = steps(['text']), decimals = 0 } = {}) => ({
  type: 'stat',
  title,
  description,
  datasource: DS,
  fieldConfig: { defaults: { color: { mode: 'thresholds' }, decimals, thresholds, unit, noValue: '0' }, overrides: [] },
  options: {
    colorMode: 'background',
    graphMode: 'none',
    textMode: 'value',
    reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false },
  },
  targets: [target(expr, { instant: true })],
})

/** Several named numbers in one panel. */
const multiStat = (title, list, { description, unit = 'none', noValue = '0' } = {}) => ({
  type: 'stat',
  title,
  description,
  datasource: DS,
  fieldConfig: {
    defaults: { color: { mode: 'fixed', fixedColor: 'text' }, unit, noValue },
    // Named by query: the stat panel drops legendFormat on instant queries and
    // shows "Value #A" instead.
    overrides: list.map(([, name], i) => ({
      matcher: { id: 'byFrameRefID', options: String.fromCharCode(65 + i) },
      properties: [{ id: 'displayName', value: name }],
    })),
  },
  options: {
    colorMode: 'none',
    graphMode: 'none',
    textMode: 'value_and_name',
    orientation: 'horizontal',
    justifyMode: 'auto',
    reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false },
  },
  targets: targets(list, { instant: true }),
})

const colors = (map) =>
  Object.entries(map).map(([name, color]) => ({
    matcher: { id: 'byName', options: name },
    properties: [{ id: 'color', value: { mode: 'fixed', fixedColor: color } }],
  }))

const OUTCOME_COLORS = colors({ ok: 'green', success: 'green', partial: 'orange', error: 'red', failure: 'red', cancelled: 'purple', skipped: 'text' })

/**
 * A time series. `bars` stacks counts; otherwise lines. `interval` is the
 * smallest bucket. Keep it short: Grafana snaps the query's end back to a whole
 * bucket, so 1h buckets would hide the current hour and 1d ones all of today.
 */
const series = (title, list, { description, unit = 'none', interval = '10m', bars = false, overrides = [], legend = 'list', min = 0 } = {}) => ({
  type: 'timeseries',
  title,
  description,
  datasource: DS,
  interval,
  fieldConfig: {
    defaults: {
      unit,
      min,
      custom: bars
        ? { drawStyle: 'bars', fillOpacity: 80, lineWidth: 1, stacking: { group: 'A', mode: 'normal' } }
        : { drawStyle: 'line', lineWidth: 2, fillOpacity: 0, spanNulls: true, showPoints: 'auto' },
    },
    overrides,
  },
  options: {
    legend: legend === 'table' ? { displayMode: 'table', placement: 'right', calcs: ['sum'] } : { displayMode: 'list', placement: 'bottom' },
    tooltip: { mode: 'multi', sort: 'desc' },
  },
  targets: targets(list),
})

const logs = (title, expr, { description } = {}) => ({
  type: 'logs',
  title,
  description,
  datasource: DS,
  options: { showTime: true, wrapLogMessage: true, sortOrder: 'Descending', enableLogDetails: true, dedupStrategy: 'none' },
  targets: [target(expr)],
})

const pie = (title, expr, by, { description } = {}) => ({
  type: 'piechart',
  title,
  description,
  datasource: DS,
  interval: '10m',
  fieldConfig: { defaults: { unit: 'none' }, overrides: [] },
  options: {
    pieType: 'donut',
    legend: { displayMode: 'table', placement: 'right', values: ['value', 'percent'] },
    // Summed over a range query: an instant query reaches the pie as a single
    // unlabelled "Value #A".
    reduceOptions: { calcs: ['sum'], fields: '', values: false },
  },
  targets: [target(expr, { legend: `{{${by}}}` })],
})

/** Labels of an instant query (or several, merged on their labels) as table columns. */
const table = (title, list, { description, rename = {}, sortBy, hide = [], overrides = [] } = {}) => ({
  type: 'table',
  title,
  description,
  datasource: DS,
  fieldConfig: { defaults: { custom: { align: 'auto', cellOptions: { type: 'auto' } }, noValue: '0' }, overrides },
  options: { showHeader: true, cellHeight: 'sm', ...(sortBy && { sortBy: [{ displayName: sortBy, desc: true }] }) },
  targets: list.map(([expr], i) => ({ ...target(expr, { instant: true, ref: String.fromCharCode(65 + i) }), format: 'table' })),
  transformations: [
    { id: 'merge', options: {} },
    { id: 'organize', options: { excludeByName: Object.fromEntries(['Time', ...hide].map((k) => [k, true])), renameByName: rename } },
  ],
})

const sumRange = (expr) => `sum(count_over_time(${expr} [$__range])) or vector(0)`

// ---------------------------------------------------------------- Status

row('Status (selected range)')

place(stat('Requests', sumRange(req()), { description: 'Requests the Workers answered (CORS preflights excluded).' }), 3, 4)
place(
  stat('5xx responses', sumRange(req(' | status >= 500')), {
    description: 'Responses with a 5xx status: a handler threw, or caught an error and answered 500. "Recent problems" below has the paths and errors.',
    thresholds: GOOD_IS_ZERO,
  }),
  3,
  4,
)
place(
  stat(
    'p95 latency',
    `max(quantile_over_time(0.95, ${req(' | route != "(not found)"')} | unwrap duration_ms [$__range]) by (worker))`,
    {
      description: 'Slowest worker\'s 95th-percentile response time. Edge-cache hits are a few ms; a D1 query or upstream fetch on a miss is most of the rest.',
      unit: 'ms',
      thresholds: steps(['green'], ['orange', 500], ['red', 1500]),
    },
  ),
  3,
  4,
)
place(
  stat('Failed cron runs', sumRange(cron(' | outcome = "error"')), {
    description: 'Scheduled runs that threw (or whose main job failed). Partial runs are counted separately.',
    thresholds: GOOD_IS_ZERO,
  }),
  3,
  4,
)
place(
  stat('Partial cron runs', sumRange(cron(' | outcome = "partial"')), {
    description: 'Runs where one part failed and the rest went on: a Last.fm hiccup during ingest, a failed gas-price refresh, a rot check that threw. The warning says which.',
    thresholds: steps(['green'], ['orange', 1], ['red', 20]),
  }),
  3,
  4,
)
place(
  stat('Failed workflows', sumRange(wf(' | outcome = "failure"')), {
    description: 'GitHub Actions runs (deploy, deploy-workers, ingest-photos, note-og) with a failed job.',
    thresholds: GOOD_IS_ZERO,
  }),
  3,
  4,
)
place(
  stat('Last listening tick', `max(max_over_time({job="cailinpitt", kind="cron", worker="listening"} | json | unwrap ts [1h]))`, {
    description: 'The listening cron runs every minute, so this should never be more than a minute or two old. Older means cron triggers, the Worker, or the Loki push stopped.',
    unit: 'dateTimeFromNow',
  }),
  3,
  4,
)
place(
  stat('Last deploy', `max(max_over_time(${wf(' | workflow = "deploy" | outcome = "success"')} | unwrap ts [30d]))`, {
    description: 'Last successful GitHub Pages deploy of the site (looks back 30 days).',
    unit: 'dateTimeFromNow',
  }),
  3,
  4,
)

// ---------------------------------------------------------------- Cron

row('Scheduled jobs')

place(
  multiStat(
    'Last successful run',
    [
      [`max(max_over_time(${cronOf('listening', ' | outcome != "error"')} | unwrap ts [1d]))`, 'listening (every min)'],
      [`max(max_over_time(${cronOf('moving', ' | outcome != "error"')} | unwrap ts [1d]))`, 'moving (every 10 min)'],
      [`max(max_over_time(${cronOf('reading', ' | outcome != "error"')} | unwrap ts [3d]))`, 'reading (hourly)'],
      [`max(max_over_time(${cronOf('watching', ' | outcome != "error"')} | unwrap ts [3d]))`, 'watching (hourly)'],
    ],
    {
      description: 'When each cron last finished without an error. Further back than its cadence means runs are failing or not happening (CPU/subrequest limits, a bad deploy, a missing secret).',
      unit: 'dateTimeFromNow',
      noValue: 'never',
    },
  ),
  6,
  8,
)
place(
  series(
    'Cron runs by outcome',
    [[`sum by (outcome) (count_over_time(${cron()} [$__interval]))`, '{{outcome}}']],
    { bars: true, overrides: OUTCOME_COLORS, description: 'Listening runs every minute, moving every 10, reading and watching hourly.' },
  ),
  9,
  8,
)
place(
  series('Cron run duration (max)', [[`max by (worker) (max_over_time(${cron()} | unwrap duration_ms [$__interval]))`, '{{worker}}']], {
    unit: 'ms',
    description: 'Wall time of each run, including D1 and upstream fetches. Reading and watching stop themselves around their deadlines; a run pinned there is doing more work than it can finish.',
  }),
  9,
  8,
)

// Listening
place(
  series(
    'Listening: what each tick did',
    [[`sum by (work) (count_over_time(${cronOf('listening')} [$__interval]))`, '{{work}}']],
    {
      bars: true,
      description:
        'Every tick ingests from Last.fm, then runs one unit of heavy work. ingest: it stored a batch and stopped there. reconcile: the straggler sweep filled gaps. stats/heatmap: the KV blobs were refreshed. enrich: genre/origin lookups. period: week/month/year blobs computed. idle: nothing was due.',
    },
  ),
  12,
  8,
)
place(
  series(
    'Listening: scrobbles stored and periods computed',
    [
      [`sum(sum_over_time(${cronOf('listening')} | unwrap stored [$__interval]))`, 'scrobbles stored'],
      [`sum(sum_over_time(${cronOf('listening', ' | work = "reconcile"')} | unwrap reconciled [$__interval]))`, 'filled by reconcile'],
      [`sum(sum_over_time(${cronOf('listening', ' | work = "period" | backfill = "false"')} | unwrap periods [$__interval]))`, 'periods (live)'],
      [`sum(sum_over_time(${cronOf('listening', ' | work = "period" | backfill = "true"')} | unwrap periods [$__interval]))`, 'periods (backfill)'],
    ],
    { bars: true, description: 'Stored is new rows in D1 from Last.fm. A flat zero for hours while you\'re listening means ingest is broken.' },
  ),
  12,
  8,
)

// Reading / watching / moving
place(
  series(
    'Reading: hourly sync, enrichment and link rot',
    [
      [`sum(sum_over_time(${cronOf('reading')} | unwrap rot_checked [$__interval]))`, 'links checked'],
      [`sum(sum_over_time(${cronOf('reading')} | unwrap rot_dead [$__interval]))`, 'found dead'],
      [`sum(sum_over_time(${cronOf('reading')} | unwrap rot_archived [$__interval]))`, 'archive found'],
      [`sum(sum_over_time(${cronOf('reading')} | unwrap enrich_updated [$__interval]))`, 'articles re-enriched'],
      [`sum(sum_over_time(${cronOf('reading')} | unwrap sync_coversMirrored [$__interval]))`, 'covers mirrored'],
      [`max(max_over_time(${cronOf('reading')} | unwrap sync_coversRemaining [$__interval]))`, 'covers still to mirror'],
    ],
    { description: 'From the hourly reading cron: the Hardcover book sync, article re-enrichment, and the link-rot check. Covers still to mirror should drain to 0.' },
  ),
  8,
  8,
)
place(
  series(
    'Watching: Letterboxd sync',
    [
      [`sum(sum_over_time(${cronOf('watching')} | unwrap added [$__interval]))`, 'films added'],
      [`sum(sum_over_time(${cronOf('watching')} | unwrap changed [$__interval]))`, 'rows changed'],
      [`sum(sum_over_time(${cronOf('watching')} | unwrap postersMirrored [$__interval]))`, 'posters mirrored'],
      [`max(max_over_time(${cronOf('watching')} | unwrap postersRemaining [$__interval]))`, 'posters still to mirror'],
    ],
    { description: 'From the hourly watching cron. Posters still to mirror should drain to 0.' },
  ),
  8,
  8,
)
place(
  series(
    'Moving: Strava and gas-price sync',
    [
      [`sum(sum_over_time(${cronOf('moving')} | unwrap added [$__interval]))`, 'activities added'],
      [`sum(sum_over_time(${cronOf('moving')} | unwrap changed [$__interval]))`, 'rows changed'],
      [`sum(sum_over_time(${cronOf('moving')} | unwrap gas_weeks [$__interval]))`, 'gas-price weeks stored'],
      [`sum(count_over_time(${cronOf('moving', ' | complete = "false"')} [$__interval]))`, 'syncs cut short by page budget'],
    ],
    { description: 'From the 10-minute moving cron. "Cut short" means the sync hit PAGE_BUDGET before reaching the end; the next run carries on.' },
  ),
  8,
  8,
)

// ---------------------------------------------------------------- Requests

row('Requests')

place(
  series('Requests by worker', [[`sum by (worker) (count_over_time(${req()} [$__interval]))`, '{{worker}}']], {
    bars: true,
    interval: '15m',
    description: 'notes also serves cailinpitt.com/notes/*, so its count includes page views of notes. listening includes the now-playing bar, which each open tab polls once a minute.',
  }),
  12,
  8,
)
place(
  series(
    'Responses by status class',
    [[`sum by (class) (count_over_time(${req(' | label_format class="{{ substr 0 1 .status }}xx"')} [$__interval]))`, '{{class}}']],
    {
      bars: true,
      interval: '15m',
      overrides: colors({ '2xx': 'green', '3xx': 'blue', '4xx': 'orange', '5xx': 'red' }),
      description: '3xx is mostly the Workers redirecting a browser to the site page; 4xx is bad input, rejected Turnstile, missing ids and scanner noise.',
    },
  ),
  12,
  8,
)
place(
  series(
    'p95 latency by worker',
    [[`max by (worker) (quantile_over_time(0.95, ${req(' | route != "(not found)"')} | unwrap duration_ms [$__interval]) by (worker))`, '{{worker}}']],
    { unit: 'ms', interval: '15m', description: 'Wall time inside the Worker, start of fetch to response.' },
  ),
  12,
  8,
)
place(
  series('5xx by worker', [[`sum by (worker) (count_over_time(${req(' | status >= 500')} [$__interval]))`, '{{worker}}']], {
    bars: true,
    interval: '15m',
    description: 'Server errors. The error text is under "Recent problems".',
  }),
  12,
  8,
)
place(
  table(
    'Routes',
    [
      [`sum by (worker, method, route) (count_over_time(${req()} [$__range]))`],
      [`sum by (worker, method, route) (count_over_time(${req(' | status >= 500')} [$__range]))`],
      [`quantile_over_time(0.95, ${req()} | unwrap duration_ms [$__range]) by (worker, method, route)`],
    ],
    {
      description: 'Every route template in the selected range: ids, years and period keys fold to :id. 404s are grouped as (not found).',
      rename: { 'Value #A': 'requests', 'Value #B': '5xx', 'Value #C': 'p95 ms' },
      sortBy: 'requests',
      overrides: [
        { matcher: { id: 'byName', options: 'p95 ms' }, properties: [{ id: 'unit', value: 'ms' }, { id: 'decimals', value: 0 }] },
        {
          matcher: { id: 'byName', options: '5xx' },
          properties: [
            { id: 'custom.cellOptions', value: { type: 'color-text' } },
            { id: 'thresholds', value: steps(['text'], ['red', 1]) },
          ],
        },
      ],
    },
  ),
  12,
  10,
)
place(pie('Clients', `sum by (client) (count_over_time(${req()} [$__interval]))`, 'client', {
  description: 'From the user agent. cli is curl/wget and friends hitting the text views; bot is crawlers and link previews; none sent no user agent.',
}), 6, 10)
place(
  {
    ...table('Countries', [[`topk(15, sum by (country) (count_over_time(${req()} [$__range])))`]], {
      description: 'Top 15 by request count, from Cloudflare\'s geolocation of the visitor.',
      rename: { 'Value #A': 'requests', Value: 'requests' },
      sortBy: 'requests',
    }),
  },
  6,
  10,
)
place(
  table('Not found (top paths)', [[`topk(25, sum by (worker, path) (count_over_time(${req(' | route = "(not found)"')} [$__range])))`]], {
    description: 'The paths that 404ed most. Mostly scanners; a real path here is a broken link somewhere.',
    rename: { 'Value #A': 'hits', Value: 'hits' },
    sortBy: 'hits',
  }),
  24,
  8,
)

// ---------------------------------------------------------------- Interactions

row('What people did')

const writes = [
  ['comments', '/comments', 'POST', 'comments posted'],
  ['comments', '/upvotes', 'POST', 'upvotes'],
  ['guestbook', '/entries', 'POST', 'guestbook entries'],
  ['notes', '/notes', 'POST', 'notes published'],
  ['photos', '/ingest', 'POST', 'photos uploaded'],
  ['reading', '/ingest', 'POST', 'links saved'],
  ['moving', '/scooter', 'POST', 'scooter rides logged'],
]
const writeExpr = ([worker, route, method], ok = true) =>
  `{job="cailinpitt", kind="request", worker="${worker}"} | json | route = "${route}" | method = "${method}" | status ${ok ? '< 400' : '>= 400'}`

place(
  multiStat(
    'In range',
    writes.map((w) => [`sum(count_over_time(${writeExpr(w)} [$__range]))`, w[3]]),
    { description: 'Successful writes in the selected range. Comments, guestbook and upvotes are visitors; the rest are you (iOS Shortcuts, the notes composer, the scooter logger).' },
  ),
  6,
  10,
)
place(
  series(
    'Writes',
    writes.map((w) => [`sum(count_over_time(${writeExpr(w)} [$__interval]))`, w[3]]),
    { bars: true },
  ),
  10,
  10,
)
place(
  series(
    'Rejected writes',
    [[`sum by (worker, route) (count_over_time({job="cailinpitt", kind="request", worker=~"comments|guestbook|notes|photos|reading|moving"} | json | method = "POST" | status >= 400 [$__interval]))`, '{{worker}} {{route}}']],
    {
      bars: true,
      description: 'POSTs answered 4xx/5xx: failed Turnstile, validation, rate limits, a bad token. A run of these on your own endpoints (photos, reading, notes) means a Shortcut or token broke.',
    },
  ),
  8,
  10,
)

// ---------------------------------------------------------------- Workflows

row('GitHub Actions')

place(
  multiStat(
    'Last run',
    ['deploy', 'deploy-workers', 'ingest-photos', 'note-og'].map((name) => [
      `max(max_over_time(${wf(` | workflow = "${name}"`)} | unwrap ts [30d]))`,
      name,
    ]),
    {
      description: 'ingest-photos is scheduled hourly, but GitHub runs scheduled workflows on public repos only every few hours, so gaps of 6-9 h are normal.',
      unit: 'dateTimeFromNow',
      noValue: 'never',
    },
  ),
  6,
  8,
)
place(
  series('Workflow runs by outcome', [[`sum by (workflow, outcome) (count_over_time(${wf()} [$__interval]))`, '{{workflow}} {{outcome}}']], {
    bars: true,
  }),
  9,
  8,
)
place(
  series(
    'Run duration and photos ingested',
    [
      [`max by (workflow) (max_over_time(${wf()} | unwrap duration_s [$__interval]))`, '{{workflow}} (s)'],
      [`sum(sum_over_time(${wf(' | workflow = "ingest-photos"')} | unwrap photos [$__interval]))`, 'photos ingested'],
    ],
    { description: 'Duration is the whole run, queue time included. Photos counts what each ingest run found waiting in R2.' },
  ),
  9,
  8,
)
place(
  logs(
    'Workflow runs (newest first)',
    `${wf()} | line_format "{{.outcome}} · {{.workflow}} · {{.trigger}}{{ if .duration_s }} · {{.duration_s}}s{{ end }}{{ if .photos }} · {{.photos}} photo(s){{ end }}{{ if .note }} · note {{.note}}{{ end }} · {{.sha}} · {{.run_url}}"`,
  ),
  24,
  8,
)

// ---------------------------------------------------------------- Problems

row('Recent problems')

place(
  logs(
    'Server errors (newest first)',
    `${req(' | status >= 500')} | line_format "{{.status}} {{.worker}} {{.method}} {{.path}} · {{.duration_ms}} ms{{ if .error }} · {{.error}}{{ end }}"`,
    { description: 'Each 5xx, with the error the handler caught.' },
  ),
  12,
  10,
)
place(
  logs(
    'Failed and partial cron runs (newest first)',
    `${cron(' | outcome != "ok"')} | line_format "{{.outcome}} · {{.worker}}{{ if .work }} ({{.work}}){{ end }} · {{.duration_ms}} ms · {{ if .error }}{{.error}}{{ else }}{{.warning}}{{ end }}"`,
  ),
  12,
  10,
)
place(
  logs(
    'All cron runs (newest first)',
    `${cron()} | line_format "{{.outcome}} · {{.worker}}{{ if .work }} · {{.work}}{{ end }}{{ if .stored }} · stored {{.stored}}{{ end }}{{ if .added }} · added {{.added}}{{ end }}{{ if .rot_checked }} · rot {{.rot_checked}} checked/{{.rot_dead}} dead{{ end }} · {{.duration_ms}} ms"`,
    { description: 'Every scheduled run. Pick a worker above to cut the listening ticks out.' },
  ),
  24,
  10,
)

// ---------------------------------------------------------------- dashboard

const dashboard = {
  uid: UID,
  title: 'cailinpitt.com — health',
  description:
    'Requests and cron runs from the cailinpitt.com Workers ({job="cailinpitt", kind="request"|"cron"}) and GitHub Actions runs ({kind="workflow"}). See docs/MONITORING.md. Generated by scripts/grafana-dashboard.mjs; edit there, not in the UI.',
  tags: ['cailinpitt', 'health'],
  timezone: 'browser',
  editable: true,
  graphTooltip: 1,
  refresh: '1m',
  time: { from: 'now-24h', to: 'now' },
  schemaVersion: 42,
  templating: {
    list: [
      {
        type: 'custom',
        name: 'worker',
        label: 'Worker',
        query: WORKERS.join(','),
        multi: true,
        includeAll: true,
        allValue: '.+',
        current: { selected: true, text: ['All'], value: ['$__all'] },
        options: [],
      },
    ],
  },
  annotations: {
    list: [
      {
        builtIn: 1,
        datasource: { type: 'grafana', uid: '-- Grafana --' },
        enable: true,
        hide: true,
        iconColor: 'rgba(0, 211, 255, 1)',
        name: 'Annotations & Alerts',
        type: 'dashboard',
      },
      {
        name: 'Deploys',
        datasource: DS,
        enable: true,
        iconColor: 'blue',
        expr: wf(' | workflow =~ "deploy|deploy-workers" | outcome = "success"'),
        titleFormat: '{{workflow}}',
        textFormat: '{{sha}}',
        instant: false,
      },
    ],
  },
  panels,
}

process.stdout.write(`${JSON.stringify(dashboard, null, 2)}\n`)
