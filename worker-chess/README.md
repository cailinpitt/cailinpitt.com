# worker-chess

My Chess.com games, rolled up per day for [/timeline](https://cailinpitt.com/timeline):
games played, win/loss/draw, and rating per time class. Data comes from Chess.com's
[public API](https://www.chess.com/news/view/published-data-api), which needs no key.

## API

- `GET /days` — newest 30 days played, plus `nextCursor`
- `GET /days?before=YYYY-MM-DD&limit=N` — older days (limit ≤ 100)
- `GET /days?date=YYYY-MM-DD` — one day

Days are US Central.

## Sync

An hourly cron reads this month's archive (and last month's until it has closed).
History older than that is loaded once with `scripts/chess-backfill.mjs`. If the cron
is ever down for more than a month, re-run the backfill; it is safe to repeat.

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
