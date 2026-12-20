#!/usr/bin/env node
// Builds the "cailinpitt.com — health" Grafana dashboard: LogQL over the events
// the Workers and the GitHub workflows push to Loki (docs/MONITORING.md), plus
// a Visitors row read from Cloudflare Web Analytics' GraphQL API through the
// "Cloudflare Web Analytics" Infinity datasource.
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

// Cloudflare Web Analytics (the beacon in index.html). Read through an Infinity
// datasource that holds an API token with Account Analytics: Read; see
// docs/MONITORING.md. The site tag is the one Web Analytics files the site
// under, not the beacon token.
const CF = { type: 'yesoreyeram-infinity-datasource', uid: 'fg6lb17wtnjlsb' }
const CF_ACCOUNT = 'f9f90a7b41e03a20b21fe09a1a465eeb'
const CF_SITE = 'f5fbb84094c044048d0cc3cb7414b665'

const WORKERS = ['chess', 'comments', 'guestbook', 'listening', 'moving', 'notes', 'photos', 'reading', 'watching']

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
const table = (title, list, { description, rename = {}, sortBy, hide = [], overrides = [], order = [] } = {}) => ({
  type: 'table',
  title,
  description,
  datasource: DS,
  fieldConfig: { defaults: { custom: { align: 'auto', cellOptions: { type: 'auto' } }, noValue: '0' }, overrides },
  options: { showHeader: true, cellHeight: 'sm', ...(sortBy && { sortBy: [{ displayName: sortBy, desc: true }] }) },
  targets: list.map(([expr], i) => ({ ...target(expr, { instant: true, ref: String.fromCharCode(65 + i) }), format: 'table' })),
  transformations: [
    { id: 'merge', options: {} },
    {
      id: 'organize',
      options: {
        excludeByName: Object.fromEntries(['Time', ...hide].map((k) => [k, true])),
        renameByName: rename,
        // Column order, by the fields' names before renaming; the rest follow.
        indexByName: Object.fromEntries(order.map((k, i) => [k, i])),
      },
    },
  ],
})

// ---------------------------------------------------------------- Cloudflare Web Analytics

/**
 * One Web Analytics GraphQL query as an Infinity target. `node` is a
 * rumPageloadEventsAdaptiveGroups / rumWebVitalsEventsAdaptiveGroups selection,
 * aliased `rows`; `columns` are [selector, name, type]. Bots are left out and
 * the range is the dashboard's (Cloudflare allows at most 93 days per query and
 * keeps 6 months).
 */
const cfTarget = (dataset, selection, columns, { limit = 25, order = 'count_DESC', filter = '', ref = 'A' } = {}) => ({
  refId: ref,
  datasource: CF,
  type: 'graphql',
  source: 'url',
  parser: 'backend',
  format: 'table',
  url: 'https://api.cloudflare.com/client/v4/graphql',
  url_options: {
    method: 'POST',
    body_type: 'graphql',
    body_content_type: 'application/json',
    body_graphql_query: `{ viewer { accounts(filter: { accountTag: "${CF_ACCOUNT}" }) {
  rows: ${dataset}(
    limit: ${limit}
    orderBy: [${order}]
    filter: { siteTag: "${CF_SITE}", bot: 0, datetime_geq: "\${__from:date:iso}", datetime_leq: "\${__to:date:iso}"${filter} }
  ) { ${selection} }
} } }`,
    body_graphql_variables: '{}',
  },
  root_selector: 'data.viewer.accounts[0].rows',
  columns: columns.map(([selector, text, type = 'number']) => ({ selector, text, type })),
})

const pageloads = (selection, columns, opts) => cfTarget('rumPageloadEventsAdaptiveGroups', selection, columns, opts)

/** Page views and visits grouped by one dimension, as a table. */
const cfTable = (title, dim, name, { description, filter, limit, mappings = [] } = {}) => ({
  type: 'table',
  title,
  description,
  datasource: CF,
  fieldConfig: { defaults: { custom: { align: 'auto' }, mappings }, overrides: [] },
  options: { showHeader: true, cellHeight: 'sm', sortBy: [{ displayName: 'views', desc: true }] },
  targets: [
    pageloads(`count sum { visits } dimensions { ${dim} }`, [[`dimensions.${dim}`, name, 'string'], ['count', 'views'], ['sum.visits', 'visits']], {
      filter,
      limit,
    }),
  ],
})

/** Page views split by one dimension, as a donut. */
const cfPie = (title, dim, { description } = {}) => ({
  type: 'piechart',
  title,
  description,
  datasource: CF,
  fieldConfig: { defaults: { unit: 'none' }, overrides: [] },
  options: {
    pieType: 'donut',
    legend: { displayMode: 'table', placement: 'right', values: ['value', 'percent'] },
    reduceOptions: { calcs: ['lastNotNull'], fields: '/^views$/', values: true },
  },
  targets: [pageloads(`count dimensions { ${dim} }`, [[`dimensions.${dim}`, dim, 'string'], ['count', 'views']], { limit: 8 })],
})

const DIRECT = [{ type: 'value', options: { '': { text: '(direct / none)' } } }]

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

// ---------------------------------------------------------------- Visitors

row('Visitors (Cloudflare Web Analytics)')

const CF_NOTE = 'From Cloudflare Web Analytics (the beacon in index.html): sampled, bots excluded, and only people with JavaScript on. A query can span at most 93 days, and data is kept for 6 months.'

place(
  {
    type: 'stat',
    title: 'Page views and visits',
    description: `${CF_NOTE} A visit is someone arriving from another site (or directly); a page view is every page they then see, in-app navigation included.`,
    datasource: CF,
    fieldConfig: { defaults: { color: { mode: 'fixed', fixedColor: 'text' }, unit: 'none', noValue: '0' }, overrides: [] },
    options: { colorMode: 'none', graphMode: 'none', textMode: 'value_and_name', reduceOptions: { calcs: ['sum'], fields: '', values: false } },
    targets: [pageloads('count sum { visits }', [['count', 'page views'], ['sum.visits', 'visits']], { limit: 1, order: 'count_DESC' })],
  },
  4,
  8,
)
place(
  {
    type: 'timeseries',
    title: 'Page views and visits per hour',
    description: CF_NOTE,
    datasource: CF,
    fieldConfig: {
      defaults: { unit: 'none', min: 0, custom: { drawStyle: 'bars', fillOpacity: 70, lineWidth: 1 } },
      overrides: colors({ 'page views': 'blue', visits: 'green' }),
    },
    options: { legend: { displayMode: 'list', placement: 'bottom' }, tooltip: { mode: 'multi', sort: 'desc' } },
    targets: [
      pageloads('count sum { visits } dimensions { datetimeHour }', [['dimensions.datetimeHour', 'time', 'timestamp'], ['count', 'page views'], ['sum.visits', 'visits']], {
        limit: 5000,
        order: 'datetimeHour_ASC',
      }),
    ],
  },
  20,
  8,
)
place(cfTable('Top pages', 'requestPath', 'page', { description: `${CF_NOTE} visits = people who landed on this page first.`, limit: 50 }), 10, 10)
place(
  cfTable('Referrers', 'refererHost', 'from', {
    description: `${CF_NOTE} Where visitors came from, links within the site left out. (direct / none) is typed URLs, bookmarks, apps that strip the referrer.`,
    filter: ', refererHost_neq: "cailinpitt.com"',
    mappings: DIRECT,
  }),
  7,
  10,
)
place(cfTable('Countries', 'countryName', 'country', { description: CF_NOTE }), 7, 10)
place(cfPie('Devices', 'deviceType', { description: CF_NOTE }), 6, 8)
place(cfPie('Browsers', 'userAgentBrowser', { description: CF_NOTE }), 6, 8)
place(cfPie('Operating systems', 'userAgentOS', { description: CF_NOTE }), 6, 8)
place(
  {
    type: 'stat',
    title: 'Core Web Vitals (p75)',
    description: `${CF_NOTE} 75th percentile across the site; Google's "good" is LCP ≤ 2.5 s, INP ≤ 200 ms, CLS ≤ 0.1, TTFB ≤ 0.8 s. Blank means too few measurements in range.`,
    datasource: CF,
    fieldConfig: {
      defaults: {
        unit: 'µs',
        decimals: 0,
        color: { mode: 'thresholds' },
        thresholds: steps(['green'], ['orange', 2500000], ['red', 4000000]),
        noValue: '—',
        // Cloudflare reports -1 when it has no measurement.
        mappings: [{ type: 'value', options: { '-1': { text: '—', color: 'text' } } }],
      },
      overrides: [
        {
          matcher: { id: 'byName', options: 'INP' },
          properties: [{ id: 'thresholds', value: steps(['green'], ['orange', 200000], ['red', 500000]) }],
        },
        {
          matcher: { id: 'byName', options: 'TTFB' },
          properties: [{ id: 'thresholds', value: steps(['green'], ['orange', 800000], ['red', 1800000]) }],
        },
        {
          matcher: { id: 'byName', options: 'CLS' },
          properties: [
            { id: 'unit', value: 'none' },
            { id: 'decimals', value: 2 },
            { id: 'thresholds', value: steps(['green'], ['orange', 0.1], ['red', 0.25]) },
          ],
        },
      ],
    },
    options: { colorMode: 'value', graphMode: 'none', textMode: 'value_and_name', reduceOptions: { calcs: ['lastNotNull'], fields: '', values: false } },
    targets: [
      cfTarget(
        'rumWebVitalsEventsAdaptiveGroups',
        'quantiles { largestContentfulPaintP75 interactionToNextPaintP75 cumulativeLayoutShiftP75 timeToFirstByteP75 }',
        [
          ['quantiles.largestContentfulPaintP75', 'LCP'],
          ['quantiles.interactionToNextPaintP75', 'INP'],
          ['quantiles.cumulativeLayoutShiftP75', 'CLS'],
          ['quantiles.timeToFirstByteP75', 'TTFB'],
        ],
        { limit: 1 },
      ),
    ],
  },
  6,
  8,
)

row('Scheduled jobs')

place(
  multiStat(
    'Last successful run',
    [
      [`max(max_over_time(${cronOf('chess', ' | outcome != "error"')} | unwrap ts [3d]))`, 'chess (hourly)'],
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
    { bars: true, overrides: OUTCOME_COLORS, description: 'Listening runs every minute, moving every 10, reading, watching and chess hourly.' },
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
// Not found. Every 404 event carries the raw path, plus (since the event got
// them) the user agent and the referring page.
const nf = (filter = '') => req(` | route = "(not found)"${filter}`)
const NF_NOTE = 'Requests to the Workers (the *.cailinpitt.com APIs) that 404ed. Most are scanners probing for WordPress, .env files and the like; a real-looking path, especially one with a referrer, is a broken link.'

row('Not found')

place(
  series('404s by worker', [[`sum by (worker) (count_over_time(${nf()} [$__interval]))`, '{{worker}}']], { bars: true, description: NF_NOTE }),
  12,
  8,
)
place(pie('404s by client', `sum by (client) (count_over_time(${nf()} [$__interval]))`, 'client', {
  description: 'From the user agent. A pile of cli/bot/none here is scanning; browser 404s are more likely real people following a bad link.',
}), 6, 8)
place(
  table('404s by country', [[`topk(15, sum by (country) (count_over_time(${nf()} [$__range])))`]], {
    rename: { 'Value #A': 'hits', Value: 'hits' },
    sortBy: 'hits',
  }),
  6,
  8,
)
place(
  table(
    'Paths that 404ed',
    [
      [`topk(100, sum by (worker, method, path) (count_over_time(${nf()} [$__range])))`],
      [`max by (worker, method, path) (max_over_time(${nf()} | unwrap ts [$__range]))`],
    ],
    {
      description: `${NF_NOTE} Top 100 in the selected range.`,
      rename: { 'Value #A': 'hits', 'Value #B': 'last seen' },
      order: ['worker', 'method', 'path', 'Value #A', 'Value #B'],
      sortBy: 'hits',
      overrides: [{ matcher: { id: 'byName', options: 'last seen' }, properties: [{ id: 'unit', value: 'dateTimeFromNow' }] }],
    },
  ),
  14,
  12,
)
place(
  table('Broken links (404s with a referrer)', [[`topk(50, sum by (referer, worker, path) (count_over_time(${nf(' | referer != ""')} [$__range])))`]], {
    order: ['referer', 'worker', 'path'],
    description: 'The page a visitor or app was on when it requested a path that doesn\'t exist. Fix the link at the referrer, or add a redirect.',
    rename: { 'Value #A': 'hits', Value: 'hits' },
    sortBy: 'hits',
  }),
  10,
  12,
)
place(
  logs(
    'Recent 404s (newest first)',
    `${nf()} | line_format "{{.method}} {{.host}}{{.path}} · {{.client}}{{ if .country }} · {{.country}}{{ end }}{{ if .referer }} · from {{.referer}}{{ end }}{{ if .ua }} · {{.ua}}{{ end }}"`,
    { description: 'Every 404 with what is known about it. The user agent and referrer are only recorded on 404s.' },
  ),
  24,
  10,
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
