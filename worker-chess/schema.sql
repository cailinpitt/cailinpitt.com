-- One row per finished game, from Chess.com's monthly archives: the rollup the
-- timeline uses, plus the per-game detail /chess digs out of the PGN — the
-- opponent, the opening, how it ended, and the moves themselves.
CREATE TABLE IF NOT EXISTS games (
  id       TEXT    PRIMARY KEY,  -- Chess.com's game uuid
  end_time INTEGER NOT NULL,     -- unix seconds
  day      TEXT    NOT NULL,     -- YYYY-MM-DD in America/Chicago (src/games.ts)
  kind     TEXT    NOT NULL,     -- bullet | blitz | rapid | daily, or a variant name
  rated    INTEGER NOT NULL,
  result   TEXT    NOT NULL,     -- win | loss | draw
  rating   INTEGER NOT NULL,     -- mine, after the game
  opponent TEXT,                 -- the other side's username
  opponent_rating INTEGER,       -- theirs, after the game
  duration INTEGER,              -- seconds, from the PGN's clocks
  opening  TEXT,                 -- "King's Gambit, 2...d6", from the eco URL
  eco_code TEXT,                 -- "C30"
  termination TEXT,              -- checkmate | resignation | timeout | abandoned | a draw code
  last_move TEXT,                -- the last move I played, SAN
  moves    TEXT,                 -- the whole game, SAN, space-separated
  tournament TEXT
);

-- The daily rollup, and paging by day.
CREATE INDEX IF NOT EXISTS idx_games_day ON games (day, kind, end_time);
-- "The rating going into this day": a seek, not a scan.
CREATE INDEX IF NOT EXISTS idx_games_rating ON games (kind, rated, day, end_time);
-- The game log pages back through time.
CREATE INDEX IF NOT EXISTS idx_games_time ON games (end_time, id);

-- One row per monthly archive the cron has read.
CREATE TABLE IF NOT EXISTS months (
  month     TEXT    PRIMARY KEY,  -- YYYY/MM, as in the archive URL
  etag      TEXT,
  final     INTEGER NOT NULL DEFAULT 0,  -- read after the month closed; never again
  synced_at INTEGER NOT NULL
);
