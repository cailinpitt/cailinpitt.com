// D1 reads for the /activity API. Same shape as worker-watching's store:
// straight from D1 behind the edge cache, no precomputed blobs.

import { CAR_MPG, gasSaved, priceOn, type MonthPrice } from './gas'
import { scooterYear } from './manual'

/** Kinds a caller may filter on; mirrors ActivityKind in strava.ts. */
const KINDS = new Set(['ride', 'ebike', 'lift', 'walk', 'run', 'yoga', 'climb', 'dance', 'scooter', 'other'])

export const ACTIVITY_PAGE = 30
const MAX_ACTIVITY_PAGE = 100

// name and commute are stored but not served — the log renders a summary from
// the numbers instead. started_at/elapsed_time make an activity a *window* in
// time, which is what the listening crossover needs.
const COLS =
  'id, sport_type, kind, start_date, started_at, distance_mi, elevation_ft, moving_time, ' +
  'elapsed_time, trainer, avg_hr, max_hr, battery_start, battery_end, energy_wh, ' +
  'MIN(elapsed_time, MAX(moving_time, 0) + 1800) AS window_seconds'

export interface Activity {
  id: string
  sportType: string
  kind: string
  /** YYYY-MM-DD, athlete-local. */
  startDate: string
  /** Unix seconds, UTC. The start of the activity's window. */
  startedAt: number
  distanceMi: number
  elevationFt: number
  movingTime: number
  /** Seconds including pauses — the raw recorded span. */
  elapsedTime: number
  /** Usable window in seconds — moving time plus a pause allowance, capped at
   * what was recorded. See ActivityWindow for why raw elapsed time is wrong. */
  windowSeconds: number
  trainer: boolean
  /** Average bpm, or null without a monitor — most of the archive. */
  avgHr: number | null
  /** Peak bpm, or null on the same terms. */
  maxHr: number | null
  /** Scooter rides only: battery percent at the start and end, or null. */
  batteryStart: number | null
  batteryEnd: number | null
  /** Scooter rides only: watt-hours used across both batteries, or null. */
  energyWh: number | null
  /** Scooter rides only: dollars of gas the same miles would have cost, at that month's Atlanta price. */
  gasSaved?: number | null
}

export interface ActivityPage {
  activities: Activity[]
  /** Opaque; pass straight back to /activities. Null means the history is done. */
  nextCursor: string | null
}

export interface ScooterTotals {
  /** The scooter's own odometer, including miles from before the logger. */
  odometerMi: number
  ridingTime: number
  /** Unix seconds of the reading. */
  readAt: number
  /** Both batteries when full, or null until the logger sends it. */
  fullWh: number | null
  /** Average over rides with an energy figure, or null before the first. */
  whPerMi: number | null
  /** Gas a car would have burned on these miles, each ride at its month's price; null without prices. */
  gasSaved: number | null
  /** The latest monthly Atlanta price, dollars per gallon. */
  gasPrice: number | null
  /** Miles this calendar year: logged rides, plus the odometer's pre-logger miles in the logger's first year. */
  milesThisYear: number
  /** Logged rides this calendar year — undated miles carry no ride count. */
  ridesThisYear: number
  /** The part of milesThisYear that came from before the logger, so has no rides. */
  undatedThisYear: number
  /** Gas saved on this year's logged rides; null without prices. */
  gasSavedThisYear: number | null
}

export interface MovingBundle {
  updatedAt: number
  activities: Activity[]
  nextCursor: string | null
  /** Null until the scooter logger has posted a reading. */
  scooter: ScooterTotals | null
  counts: {
    activities: number
    rides: number
    runs: number
    lifts: number
    distanceMi: number
    /** Ride + e-bike distance, all time — narrower than distanceMi (drops walks and runs). */
    bikeMiles: number
    /** Run distance, all time. */
    runMiles: number
    movingTime: number
    activitiesThisYear: number
    ridesThisYear: number
    runsThisYear: number
    liftsThisYear: number
    distanceMiThisYear: number
    /** Ride + e-bike distance only, for the year — narrower than distanceMiThisYear. */
    bikeMilesThisYear: number
    /** Run distance, for the year. */
    runMilesThisYear: number
  }
}

interface Row {
  id: string
  sport_type: string
  kind: string
  start_date: string
  started_at: number
  distance_mi: number
  elevation_ft: number
  moving_time: number
  elapsed_time: number
  window_seconds: number
  trainer: number
  avg_hr: number | null
  max_hr: number | null
  battery_start: number | null
  battery_end: number | null
  energy_wh: number | null
}

const toActivity = (r: Row): Activity => ({
  id: r.id,
  sportType: r.sport_type,
  kind: (r.kind as Activity['kind']) ?? 'other',
  startDate: r.start_date,
  startedAt: r.started_at,
  distanceMi: r.distance_mi,
  elevationFt: r.elevation_ft,
  movingTime: r.moving_time,
  elapsedTime: r.elapsed_time,
  windowSeconds: r.window_seconds,
  trainer: r.trainer === 1,
  avgHr: r.avg_hr ?? null,
  maxHr: r.max_hr ?? null,
  batteryStart: r.battery_start ?? null,
  batteryEnd: r.battery_end ?? null,
  energyWh: r.energy_wh ?? null,
})

// Composite cursor — `<start_date>:<id>` — because start_date is not unique:
// two rides in one day are ordinary, and a bare date cursor would drop one at
// each page boundary.
const encodeCursor = (a: Activity): string => `${a.startDate}:${a.id}`

function decodeCursor(raw: string | null): [string, string] | null {
  if (!raw) return null
  const at = raw.indexOf(':')
  if (at < 1) return null
  const date = raw.slice(0, at)
  const id = raw.slice(at + 1)
  return /^\d{4}-\d{2}-\d{2}$/.test(date) && /^(scooter-)?\d+$/.test(id) ? [date, id] : null
}

/** Prices each scooter ride's miles at its month's gas price; one query, and only when there's a scooter ride. */
async function withGasSaved(db: D1Database, activities: Activity[]): Promise<Activity[]> {
  if (!activities.some((a) => a.kind === 'scooter')) return activities
  const { results } = await db.prepare('SELECT week AS month, price FROM gas_prices ORDER BY week').all<MonthPrice>()
  const prices = results ?? []
  if (!prices.length) return activities
  return activities.map((a) =>
    a.kind === 'scooter'
      ? { ...a, gasSaved: Math.round((a.distanceMi / CAR_MPG) * priceOn(a.startDate, prices) * 100) / 100 }
      : a,
  )
}

export async function fetchActivities(
  db: D1Database,
  cursor: string | null,
  limit: number,
  kind?: string | null,
): Promise<ActivityPage> {
  const size = Math.min(Math.max(limit, 1), MAX_ACTIVITY_PAGE)
  const from = decodeCursor(cursor)
  const filtered = kind != null && KINDS.has(kind)

  const where: string[] = []
  const binds: unknown[] = []
  if (from) {
    where.push('(start_date, id) < (?, ?)')
    binds.push(from[0], from[1])
  }
  if (filtered) {
    where.push('kind = ?')
    binds.push(kind)
  }

  const clause = where.length ? `WHERE ${where.join(' AND ')}` : ''
  // One extra row to learn whether another page exists without a COUNT.
  const { results } = await db
    .prepare(`SELECT ${COLS} FROM activities ${clause} ORDER BY start_date DESC, id DESC LIMIT ?`)
    .bind(...binds, size + 1)
    .all<Row>()

  const rows = await withGasSaved(db, (results ?? []).map(toActivity))
  const hasMore = rows.length > size
  const activities = hasMore ? rows.slice(0, size) : rows
  return {
    activities,
    nextCursor: hasMore && activities.length ? encodeCursor(activities[activities.length - 1]) : null,
  }
}

/** Activities on `date` — an index seek, for /timeline's permalink. */
export async function fetchActivitiesOnDate(db: D1Database, date: string): Promise<Activity[]> {
  const { results } = await db
    .prepare(`SELECT ${COLS} FROM activities WHERE start_date = ?1 ORDER BY id DESC`)
    .bind(date)
    .all<Row>()
  return withGasSaved(db, (results ?? []).map(toActivity))
}

export interface ActivityNow {
  lastActivity: Activity | null
  updatedAt: number
}

/** One row, for whatever renders a single line. */
export async function buildNow(db: D1Database): Promise<ActivityNow> {
  const row = await db
    .prepare(`SELECT ${COLS} FROM activities ORDER BY start_date DESC, id DESC LIMIT 1`)
    .first<Row>()

  return {
    lastActivity: row ? (await withGasSaved(db, [toActivity(row)]))[0] : null,
    updatedAt: Math.floor(Date.now() / 1000),
  }
}

interface YearTotals {
  activities: number
  rides: number
  runs: number
  lifts: number
  distanceMi: number
  bikeMiles: number
  runMiles: number
}

const EMPTY_YEAR: YearTotals = {
  activities: 0,
  rides: 0,
  runs: 0,
  lifts: 0,
  distanceMi: 0,
  bikeMiles: 0,
  runMiles: 0,
}

function parseByYear(byYear: string | undefined): Record<string, Partial<YearTotals>> {
  if (!byYear) return {}
  try {
    const parsed = JSON.parse(byYear) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, Partial<YearTotals>>)
      : {}
  } catch {
    return {}
  }
}

function yearFrom(byYear: string | undefined, year: number): YearTotals {
  const found = parseByYear(byYear)[String(year)]
  return found ? { ...EMPTY_YEAR, ...found } : EMPTY_YEAR
}

/** All-time bike/run distance and run count, summed from the per-year breakdown so no stats column is needed. */
function allTimeFrom(byYear: string | undefined): { bikeMiles: number; runMiles: number; runs: number } {
  let bikeMiles = 0
  let runMiles = 0
  let runs = 0
  for (const y of Object.values(parseByYear(byYear))) {
    bikeMiles += y.bikeMiles ?? 0
    runMiles += y.runMiles ?? 0
    runs += y.runs ?? 0
  }
  return { bikeMiles: Math.round(bikeMiles * 10) / 10, runMiles: Math.round(runMiles * 10) / 10, runs }
}

export async function buildBundle(db: D1Database, year: number): Promise<MovingBundle> {
  const [page, counts, scooter, efficiency, rides, prices] = await Promise.all([
    fetchActivities(db, null, ACTIVITY_PAGE),
    db
      .prepare(
        'SELECT activities, rides, lifts, distance_mi, moving_time, by_year FROM stats WHERE id = 1',
      )
      .first<{
        activities: number
        rides: number
        lifts: number
        distance_mi: number
        moving_time: number
        by_year: string
      }>(),
    db
      .prepare('SELECT odometer_mi, riding_time, updated_at, full_wh FROM scooter WHERE id = 1')
      .first<{ odometer_mi: number; riding_time: number; updated_at: number; full_wh: number | null }>(),
    db
      .prepare(
        `SELECT SUM(energy_wh) AS wh, SUM(distance_mi) AS mi FROM activities
         WHERE kind = 'scooter' AND energy_wh IS NOT NULL`,
      )
      .first<{ wh: number | null; mi: number | null }>(),
    db
      .prepare(`SELECT start_date, distance_mi FROM activities WHERE kind = 'scooter'`)
      .all<{ start_date: string; distance_mi: number }>(),
    db.prepare('SELECT week AS month, price FROM gas_prices ORDER BY week').all<MonthPrice>(),
  ])
  const monthly = prices.results ?? []
  const saved = scooter
    ? gasSaved(
        (rides.results ?? []).map((r) => ({ startDate: r.start_date, distanceMi: r.distance_mi })),
        monthly,
        scooter.odometer_mi,
      )
    : null
  const year_ = scooterYear(
    (rides.results ?? []).map((r) => ({ startDate: r.start_date, distanceMi: r.distance_mi })),
    scooter?.odometer_mi ?? 0,
    year,
  )
  // Undated miles ride along in the odometer argument, priced like gasSaved prices them.
  const savedThisYear = scooter ? gasSaved(year_.rides, monthly, year_.miles) : null
  const whPerMi = efficiency?.wh && efficiency.mi ? Math.round((efficiency.wh / efficiency.mi) * 10) / 10 : null

  const thisYear = yearFrom(counts?.by_year, year)
  const allTime = allTimeFrom(counts?.by_year)

  return {
    updatedAt: Math.floor(Date.now() / 1000),
    activities: page.activities,
    nextCursor: page.nextCursor,
    scooter: scooter
      ? {
          odometerMi: scooter.odometer_mi,
          ridingTime: scooter.riding_time,
          readAt: scooter.updated_at,
          fullWh: scooter.full_wh ?? null,
          whPerMi,
          gasSaved: saved,
          gasPrice: monthly.length ? monthly[monthly.length - 1].price : null,
          milesThisYear: year_.miles,
          ridesThisYear: year_.rides.length,
          undatedThisYear: year_.undated,
          gasSavedThisYear: savedThisYear,
        }
      : null,
    counts: {
      activities: counts?.activities ?? 0,
      rides: counts?.rides ?? 0,
      runs: allTime.runs,
      lifts: counts?.lifts ?? 0,
      distanceMi: counts?.distance_mi ?? 0,
      bikeMiles: allTime.bikeMiles,
      runMiles: allTime.runMiles,
      movingTime: counts?.moving_time ?? 0,
      activitiesThisYear: thisYear.activities,
      ridesThisYear: thisYear.rides,
      runsThisYear: thisYear.runs,
      liftsThisYear: thisYear.lifts,
      distanceMiThisYear: thisYear.distanceMi,
      bikeMilesThisYear: thisYear.bikeMiles,
      runMilesThisYear: thisYear.runMiles,
    },
  }
}

export interface ActivityWindow {
  id: string
  kind: string
  /** Unix seconds, UTC. */
  startedAt: number
  /**
   * Usable window length. Not raw elapsed_time — recordings routinely run long
   * after the activity ends (2021: 1,081h elapsed vs 304h actual moving), which
   * would sweep up a whole evening after a 40-minute ride. Not raw moving_time
   * either, since that excludes genuine pauses at lights. So: moving time plus
   * a pause allowance, capped at what was recorded.
   */
  seconds: number
  /** The raw recorded span, for callers that want to see the difference. */
  elapsedTime: number
}

/** How much stopped time still counts as being on the activity. Mirrored
 * literally in COLS above, which cannot interpolate. */
const PAUSE_GRACE = 30 * 60

// Activities overlapping a time range, as bare windows — for the listening
// crossover's "was I moving when this scrobble happened". Four columns and one
// index range beats paginating /activities. Overlap, not containment: the
// lower bound is expressed on started_at alone (nothing can start more than
// MAX_ACTIVITY_SECONDS before `from` and still overlap), keeping this an
// index range instead of a full scan.
/** Generous ceiling on activity length; the longest on record is ~15.5 hours. */
const MAX_ACTIVITY_SECONDS = 24 * 60 * 60

export async function fetchWindows(
  db: D1Database,
  from: number,
  to: number,
): Promise<ActivityWindow[]> {
  const rows = await db
    .prepare(
      `SELECT id, kind, started_at, elapsed_time,
              MIN(elapsed_time, MAX(moving_time, 0) + ?4) AS window_seconds
         FROM activities
        WHERE started_at >= ?1 AND started_at < ?2
          AND started_at + MIN(elapsed_time, MAX(moving_time, 0) + ?4) > ?3
        ORDER BY started_at`,
    )
    .bind(from - MAX_ACTIVITY_SECONDS, to, from, PAUSE_GRACE)
    .all<{
      id: string
      kind: string
      started_at: number
      elapsed_time: number
      window_seconds: number
    }>()

  return rows.results.map((r) => ({
    id: r.id,
    kind: r.kind,
    startedAt: r.started_at,
    seconds: r.window_seconds,
    elapsedTime: r.elapsed_time,
  }))
}
