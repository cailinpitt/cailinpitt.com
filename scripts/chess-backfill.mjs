#!/usr/bin/env node
// Pull every Chess.com monthly archive into SQL for the chess Worker's D1.
//
//   node scripts/chess-backfill.mjs
//   cd worker-chess && npx wrangler d1 execute cailinpitt-chess \
//     --remote --file=../scripts/chess-backfill.sql
//
// Safe to re-run: every insert is an upsert on the game uuid, so it refreshes
// the per-game detail (opening, termination, moves, …) on rows that already
// exist — that is how the schema-v2 columns get filled on old games.

import { writeFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { toRow } from '../worker-chess/src/games.ts'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const OUT = path.join(ROOT, 'scripts', 'chess-backfill.sql')
const USER = process.env.CHESS_USER ?? 'ticketmasterceo'
const ROWS_PER_INSERT = 100

const quote = (value) => (value == null ? 'NULL' : `'${String(value).replace(/'/g, "''")}'`)

// The games columns in toRow's field names and SQL types:
//   s — text (quoted, NULL-able)
//   i — integer (NULL-able)
//   b — stored 0/1
const COLUMNS = [
  ['id', 'id', 's'],
  ['end_time', 'endTime', 'i'],
  ['day', 'day', 's'],
  ['kind', 'kind', 's'],
  ['rated', 'rated', 'b'],
  ['result', 'result', 's'],
  ['rating', 'rating', 'i'],
  ['opponent', 'opponent', 's'],
  ['opponent_rating', 'opponentRating', 'i'],
  ['duration', 'duration', 'i'],
  ['opening', 'opening', 's'],
  ['eco_code', 'ecoCode', 's'],
  ['termination', 'termination', 's'],
  ['last_move', 'lastMove', 's'],
  ['moves', 'moves', 's'],
  ['tournament', 'tournament', 's'],
]

const value = (row, [column, prop, type]) => {
  if (type === 'b') return row[prop] ? 1 : 0
  if (type === 'i') return row[prop] ?? 'NULL'
  return quote(row[prop])
}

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
    .map((row) => `(${COLUMNS.map((c) => value(row, c)).join(',')})`)
  statements.push(
    `INSERT INTO games (${COLUMNS.map(([c]) => c).join(', ')}) VALUES\n${values.join(',\n')}\nON CONFLICT(id) DO UPDATE SET\n${COLUMNS.filter(
      ([c]) => c !== 'id',
    )
      .map(([c]) => `  ${c} = excluded.${c}`)
      .join(',\n')}\n;`,
  )
}

await writeFile(OUT, statements.join('\n') + '\n')
console.log(`✓ ${rows.length} games from ${archives.length} months → scripts/chess-backfill.sql`)
