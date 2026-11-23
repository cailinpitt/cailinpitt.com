// Gas money a scooter ride saved, priced at what gas cost in Atlanta the month it happened.
// No imports, so the site's tests can load it without the Workers types.

/** BLS average price, unleaded regular, Atlanta-Sandy Springs-Roswell. Monthly. */
export const BLS_SERIES = 'APUS35C74714'
/** EPA's typical passenger car. Matches CAR_MPG on the site. */
export const CAR_MPG = 22

/**
 * The request for the months from January of `fromYear` through `toYear`. Without
 * a key it uses v1, whose daily limit is per IP and so shared with other Workers.
 */
export function blsRequest(fromYear: number, toYear: number, apiKey?: string): { url: string; body: string } {
  const query = { seriesid: [BLS_SERIES], startyear: String(fromYear), endyear: String(toYear) }
  return apiKey
    ? { url: 'https://api.bls.gov/publicAPI/v2/timeseries/data/', body: JSON.stringify({ ...query, registrationkey: apiKey }) }
    : { url: 'https://api.bls.gov/publicAPI/v1/timeseries/data/', body: JSON.stringify(query) }
}

export interface MonthPrice {
  /** YYYY-MM-01. */
  month: string
  /** Dollars per gallon. */
  price: number
}

/** The months in a BLS response, oldest first. Skips the annual average (M13) and missing values ("-"). */
export function parseBlsPrices(body: unknown): MonthPrice[] {
  const series = (body as { Results?: { series?: { data?: unknown }[] } })?.Results?.series
  const rows = series?.[0]?.data
  if (!Array.isArray(rows)) return []
  const out: MonthPrice[] = []
  for (const row of rows) {
    const { year, period, value } = (row ?? {}) as { year?: unknown; period?: unknown; value?: unknown }
    const m = typeof period === 'string' ? /^M(0[1-9]|1[0-2])$/.exec(period) : null
    const price = Number(value)
    if (typeof year === 'string' && /^\d{4}$/.test(year) && m && price > 0 && price < 20) {
      out.push({ month: `${year}-${m[1]}-01`, price })
    }
  }
  return out.sort((a, b) => a.month.localeCompare(b.month))
}

/**
 * The price in effect on `date`: its month's, else the latest month before it
 * (BLS publishes mid-month for the month before), else the earliest known.
 */
export function priceOn(date: string, prices: MonthPrice[]): number {
  let found = prices[0].price
  for (const p of prices) {
    if (p.month <= date) found = p.price
    else break
  }
  return found
}

/**
 * Dollars of gas the scooter's miles would have cost in a car. Logged rides are
 * priced at their own month; the odometer's miles from before the logger have no
 * date, so they take the price of the first logged ride. Null without prices.
 */
export function gasSaved(
  rides: { startDate: string; distanceMi: number }[],
  pricesAscending: MonthPrice[],
  odometerMi: number,
): number | null {
  if (!pricesAscending.length) return null
  const sorted = [...rides].sort((a, b) => a.startDate.localeCompare(b.startDate))
  let dollars = 0
  let logged = 0
  for (const ride of sorted) {
    dollars += (ride.distanceMi / CAR_MPG) * priceOn(ride.startDate, pricesAscending)
    logged += ride.distanceMi
  }
  const before = Math.max(odometerMi - logged, 0)
  const firstPrice = sorted.length
    ? priceOn(sorted[0].startDate, pricesAscending)
    : pricesAscending[pricesAscending.length - 1].price
  dollars += (before / CAR_MPG) * firstPrice
  return Math.round(dollars * 100) / 100
}
