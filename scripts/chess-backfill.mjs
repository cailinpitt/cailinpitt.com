#!/usr/bin/env node
// Pull every Chess.com monthly archive into SQL for the chess Worker's D1.
//
//   npm run chess:backfill
//   cd worker-chess && npx wrangler d1 execute cailinpitt-chess \
//     --remote --file=../scripts/chess-backfill.sql
//
// Safe to re-run: every insert is INSERT OR IGNORE on the game uuid.

import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toRow } from '../worker-chess/src/games.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'scripts', 'chess-backfill.sql')
const USER = process.env.CHESS_USER ?? 'ticketmasterceo'
const ROWS_PER_INSERT = 100

const quote = (value) => `'${String(value).replace(/'/g, "''")}'`

async function getJSON(url) {
  const res = await fetch(url, {
    headers: { 'user-agent': 'cailinpitt.com chess backfill' },
    signal: AbortSignal.timeout(60_000),
  })
  if (!res.ok) throw new Error(`Chess.com ${res.status} for ${url}`)
  return res.json()
}

const { archives } = await getJSON(`https://api.chess.com/pub/player/${USER}/games/archives`)
const rows = []
// One at a time: Chess.com rate-limits parallel requests.
for (const url of archives) {
  const { games } = await getJSON(url)
  for (const game of games) {
    const row = toRow(game, USER)
    if (row) rows.push(row)
  }
  console.log(`  ${url.slice(-7)}  ${games.length} games`)
}

const statements = []
for (let i = 0; i < rows.length; i += ROWS_PER_INSERT) {
  const values = rows
    .slice(i, i + ROWS_PER_INSERT)
    .map(
      (r) =>
        `(${quote(r.id)},${r.endTime},${quote(r.day)},${quote(r.kind)},${r.rated ? 1 : 0},${quote(r.result)},${r.rating})`,
    )
  statements.push(
    `INSERT OR IGNORE INTO games (id, end_time, day, kind, rated, result, rating) VALUES\n${values.join(',\n')};`,
  )
}

await writeFile(OUT, statements.join('\n') + '\n')
console.log(`✓ ${rows.length} games from ${archives.length} months → scripts/chess-backfill.sql`)
