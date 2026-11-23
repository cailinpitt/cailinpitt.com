-- Monthly Atlanta gas prices, for pricing each scooter ride's miles at what gas cost that month.
--
-- Run once on an existing database, before deploying the Worker that reads it:
--
--   npx wrangler d1 execute cailinpitt-moving --remote --file=schema-v5.sql

CREATE TABLE IF NOT EXISTS gas_prices (
  week        TEXT    PRIMARY KEY,  -- YYYY-MM-01, the BLS month
  price       REAL    NOT NULL,     -- dollars per gallon, regular
  fetched_at  INTEGER NOT NULL      -- unix seconds
);
