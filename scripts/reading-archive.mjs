#!/usr/bin/env node
// Trigger the reading Worker's first-party archive backfill (POST /archive).
//
//   npm run reading:archive              # one pass
//   npm run reading:archive -- --all     # keep going until nothing is left
//   npm run reading:archive -- --api http://localhost:8787
//
// Needs READING_ADMIN_TOKEN in .env — the same value stored on the Worker as the
// ADMIN_TOKEN secret (`cd worker-reading && npx wrangler secret put ADMIN_TOKEN`).
//
// Each pass archives up to a handful of unarchived pages (oldest first, across
// articles and links), fetching the live page or, for one that's already gone,
// the closest Wayback capture's raw HTML. A page that can't be archived — dead
// with no snapshot, or persistently blocked — is retried a few passes, then
// left alone so it can't block the rest; --all stops when the remainder is
// empty or stops shrinking.

import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
try {
  process.loadEnvFile(path.join(ROOT, '.env'))
} catch {
  /* fall back to the ambient environment */
}

const args = process.argv.slice(2)
const ALL = args.includes('--all')
const apiArg = args.indexOf('--api')
const API = (apiArg >= 0 ? args[apiArg + 1] : process.env.READING_API) ?? 'https://reading.cailinpitt.com'

/** Politeness to the origins, not a budget: each pass fetches a handful of pages. */
const DELAY_MS = 6000

/** Hard stop, so a bug can't turn this into an unbounded loop. */
const MAX_PASSES = 200

/** Stop early if the remainder stops shrinking this many passes in a row. */
const STALL_PASSES = 10

const TOKEN = process.env.READING_ADMIN_TOKEN
if (!TOKEN) {
  console.error('✗ Missing READING_ADMIN_TOKEN in .env (the Worker\'s ADMIN_TOKEN secret).')
  process.exit(1)
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

async function pass() {
  const res = await fetch(`${API}/archive`, {
    method: 'POST',
    headers: { authorization: `Bearer ${TOKEN}` },
  })
  const body = await res.text()

  let parsed
  try {
    parsed = JSON.parse(body)
  } catch {
    // A non-JSON body means it never reached the handler — 401, 404, an edge error.
    throw new Error(`HTTP ${res.status}: ${body.trim() || '(empty)'}`)
  }
  if (!res.ok) throw new Error(parsed.error ?? `HTTP ${res.status}`)
  return parsed
}

async function main() {
  console.log(`→ ${API}/archive`)

  let previous = null
  let flat = 0
  for (let pass = 1; pass <= MAX_PASSES; pass++) {
    const result = await pass()
    console.log(
      `  pass ${String(pass).padStart(2)}  ` +
        `+${result.archived} archived, ${result.failed} failed, ${result.remaining} remaining`,
    )

    if (!ALL) return
    if (result.remaining === 0) {
      console.log('\n✓ all archivable pages archived')
      return
    }
    // A page that can't be archived drops out of the backfill after a few tries,
    // so the remainder can sit flat for a while while hopeless pages cycle
    // through their attempts. Stop once it has stopped shrinking for a run of
    // passes — either nothing is left that can land, or something is stuck.
    if (previous !== null && result.remaining >= previous) flat++
    else flat = 0
    if (flat >= STALL_PASSES) {
      console.log(
        `\n✓ done — ${result.remaining} page(s) could not be archived ` +
          `(dead with no Wayback snapshot, or the origin keeps blocking). ` +
          `Those fall back to the Wayback link, or show as dead. Re-run to retry.`,
      )
      return
    }
    previous = result.remaining
    await sleep(DELAY_MS)
  }
  console.log(`\n! stopped after ${MAX_PASSES} passes — re-run to continue`)
}

main().catch((err) => {
  console.error(`\n✗ ${err.message}`)
  process.exit(1)
})
