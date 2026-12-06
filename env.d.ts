// Root-level Env for the site's typecheck program.
//
// The tests import worker source (worker-listening/src/period.ts, etc.), which
// references the per-worker `Env` global. Each worker declares its own `Env` in
// its worker-configuration.d.ts, but those files are not in this program, and
// the two workers' `Env` interfaces conflict (e.g. ALLOWED_ORIGIN is a
// different literal in each), so they can't both be included.
//
// This declares a single merged `Env` with every binding either worker uses,
// widened to `string` where the workers pin a literal. It only exists so the
// root `tsc --noEmit` (which typechecks the tests and the worker modules they
// import) can resolve `Env`; each worker is still typechecked against its own
// precise `Env` by its own tsconfig.
/// <reference types="@cloudflare/workers-types" />

interface Env {
  KV: KVNamespace;
  DB: D1Database;
  IMAGES: R2Bucket;
  LASTFM_USER: string;
  TZ_OFFSET_SECONDS: string;
  ALLOWED_ORIGIN: string;
  MIRROR_BUDGET: string;
  // Secret bindings (not in the generated worker-configuration.d.ts).
  LASTFM_API_KEY: string;
  MOVING_API: string;
  ADMIN_TOKEN: string;
  INGEST_TOKEN: string;
  HARDCOVER_TOKEN: string;
}
