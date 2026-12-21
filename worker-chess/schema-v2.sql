-- 2026-12: the /chess page. The per-game detail it stats out — opponent,
-- opening, termination, the moves — comes from the PGN, so the old rows are
-- missing it. Run this once against the remote database, then re-run
-- scripts/chess-backfill.mjs and execute its output: the backfill is now an
-- upsert, which fills these columns on the rows that already exist.
ALTER TABLE games ADD COLUMN opponent TEXT;
ALTER TABLE games ADD COLUMN opponent_rating INTEGER;
ALTER TABLE games ADD COLUMN duration INTEGER;
ALTER TABLE games ADD COLUMN opening TEXT;
ALTER TABLE games ADD COLUMN eco_code TEXT;
ALTER TABLE games ADD COLUMN termination TEXT;
ALTER TABLE games ADD COLUMN last_move TEXT;
ALTER TABLE games ADD COLUMN moves TEXT;
ALTER TABLE games ADD COLUMN tournament TEXT;
CREATE INDEX IF NOT EXISTS idx_games_time ON games (end_time, id);
