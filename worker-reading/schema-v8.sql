-- Migration: first-party HTML archive (src/archive.ts). A copy of each saved
-- page in R2 under archive/reading/<id>.html, so a dead link has somewhere to
-- go even when the Wayback Machine never captured it.
--
--   npx wrangler d1 execute cailinpitt-reading --remote --file=schema-v8.sql
--
-- Re-running errors on the ALTERs (no ADD COLUMN IF NOT EXISTS); harmless.

-- Unix seconds the copy was stored in R2; null until it exists. The key is
-- derivable from the id (archive/reading/<id>.html), so only the timestamp is
-- worth a column.
ALTER TABLE articles ADD COLUMN archived_at INTEGER;
ALTER TABLE links ADD COLUMN archived_at INTEGER;

-- Backfill tries, capped at MAX_ARCHIVE_ATTEMPTS (src/archive.ts) so a page
-- that is dead with no snapshot — or persistently blocked — drops out of the
-- backfill query instead of blocking every row after it.
ALTER TABLE articles ADD COLUMN archive_attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE links ADD COLUMN archive_attempts INTEGER NOT NULL DEFAULT 0;
