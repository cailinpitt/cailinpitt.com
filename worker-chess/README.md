# worker-chess

My Chess.com games: the per-day rollup [/timeline](https://cailinpitt.com/timeline) uses, and the
stats bundle and game log behind the [/chess](https://cailinpitt.com/chess) page. Data comes from
Chess.com's [public API](https://www.chess.com/news/view/published-data-api), which needs no key.

The archive JSON carries no per-game detail — no moves, opening name, or termination. Those are
parsed out of each game's PGN in `src/games.ts` (pure functions, shared with the backfill and the
tests), and the opening name comes from the `eco` URL slug.

## API

- `GET /days` — newest 30 days played, plus `nextCursor`
- `GET /days?before=YYYY-MM-DD&limit=N` — older days (limit ≤ 100)
- `GET /days?date=YYYY-MM-DD` — one day
- `GET /stats` — the /chess bundle: totals and streaks, per-kind record with current/peak rating
  and a rating history, top openings, the most frequent winning/losing last moves, and how games
  end
- `GET /games?before=<end_time>:<uuid>&limit=N` — the game log, newest first (limit ≤ 200)

Days are US Central.

## Sync

An hourly cron reads this month's archive (and last month's until it has closed).
History older than that is loaded with `scripts/chess-backfill.mjs`. The backfill is an **upsert**
on the game uuid, so it is safe to repeat — and that is how a `src/games.ts` parser change reaches
old rows: re-run it and execute its SQL.

## Schema

`schema.sql` is the whole database, for fresh ones. Migrations are one-shot `schema-vN.sql` files:

```sh
npx wrangler d1 execute cailinpitt-chess --remote --file=schema-vN.sql
```

`schema-v2.sql` (2026-12) added the per-game detail columns the /chess page stats; after running
it, re-run the backfill to fill them on existing rows.

## Setup

```sh
npm install
npx wrangler d1 create cailinpitt-chess   # put the id in wrangler.jsonc
npm run schema:remote
cd .. && npm run chess:backfill           # writes scripts/chess-backfill.sql
cd worker-chess && npx wrangler d1 execute cailinpitt-chess --remote --file=../scripts/chess-backfill.sql
npm run deploy
```

Optional telemetry: `npx wrangler secret put GRAFANA_LOKI` (see `docs/MONITORING.md`).

For local development, use `npm run schema:local`, the backfill with `--local`,
then `npx wrangler dev`, and start the site with
`VITE_CHESS_API=http://localhost:8787 npm run dev`.
