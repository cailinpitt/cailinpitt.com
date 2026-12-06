# Reading API (Cloudflare Worker)

Backs [`cailinpitt.com/reading`](https://cailinpitt.com/reading) and
[`/links`](https://cailinpitt.com/links). Two sources, one ingest path, one read API:

- **Books** — pulled from [hardcover.app](https://hardcover.app)'s GraphQL API on an hourly cron.
- **Articles & links** — pushed to `/ingest` from an iOS/macOS Shortcut or a desktop bookmarklet.
  An *article* is something I read and kept (card art, excerpt, a note); a *link* is a bare
  interesting page (`{"kind":"link"}` — a compact favicon row, no art). Same endpoint annotates,
  removes, and moves a url between the two.

| File | What it does |
|---|---|
| `src/index.ts` | `scheduled` (hourly: sync ∥ re-enrich) and `fetch` (read API + `/ingest`) |
| `src/hardcover.ts` | hardcover.app GraphQL client |
| `src/sync.ts` | full-replace library ingest into D1 |
| `src/articles.ts` | url canonicalization + save / annotate / remove (articles) |
| `src/links.ts` | the same for `links` — no image mirror |
| `src/saved.ts` | move a row between `articles` and `links` (article ⇄ link) |
| `src/metadata.ts` | og:/twitter:/JSON-LD/`<p>` extraction via `HTMLRewriter`, with a link-unfurler UA retry |
| `src/enrich.ts` | hourly retry of articles *and* links whose card came back without a title |
| `src/rot.ts` | hourly link-rot check, Wayback snapshot at save time and lookup once dead, word-count backfill |
| `src/archive.ts` | first-party HTML archive: fetch + store a copy of each saved page in R2, serve it, backfill the existing archive |
| `src/annotate.ts` | make a stored copy readable on its own (`<base>` + banner) — pure, no worker bindings |
| `src/images.ts` | mirrors covers + article social cards into R2 |
| `src/store.ts` | D1 reads for the bundle and article/link pagination |
| `src/text.ts` | the `curl reading.cailinpitt.com` view |
| `schema.sql` | `books`, `articles`, `links`, `stats` (apply `schema-v6.sql`, `schema-v7.sql`, and `schema-v8.sql` to an existing DB) |

## Endpoints

| Route | Auth | Notes |
|---|---|---|
| `GET /reading.json` | — | the bundle: `currentlyReading`, `finishedBooks`, `articles`, `links`, `counts`, `nextCursor`, `nextLinkCursor` |
| `GET /articles?cursor=&limit=` | — | older articles. Cursor is `<read_at>:<id>` — composite, so two saved in the same second don't drop one at a page boundary |
| `GET /articles?from=&to=` | — | articles in a unix-seconds range, for `/timeline/:date` |
| `GET /links?cursor=&limit=` | — | older links. Cursor is `<saved_at>:<id>` |
| `GET /links?from=&to=` | — | links in a unix-seconds range |
| `GET /articles?q=&site=` `GET /links?q=&site=` | — | filtered pages (combine with `cursor`). `q`: every word must appear in the title, excerpt, note, or url. `site`: a hostname, `www.` ignored |
| `GET /stats?kind=articles\|links` | — | total, this year, saves per week (26 weeks), top 10 sites, busiest weekday, longest daily streak. Edge-cached for an hour |
| `GET /` or `/reading` | — | terminal view for CLI user-agents, else a 302 (`no-store`) |
| `GET /archive/<id>` | — | the first-party copy of a saved page, annotated (`<base>` + banner). Served even if the row was deleted — the R2 object carries the url and save date. 404 when there's no copy |
| `POST /ingest` | `Bearer INGEST_TOKEN` | save a url. `{"kind":"link"}` → `links`, otherwise `articles` |
| `PATCH /ingest` | `Bearer INGEST_TOKEN` | set/extend the note; `{"kind":…}` moves the row between tables |
| `DELETE /ingest` | `Bearer INGEST_TOKEN` | remove it (from whichever table has it, or the given `kind`) |
| `POST /sync` | `Bearer ADMIN_TOKEN` | run the Hardcover sync now (constant-time token compare) |
| `POST /archive` | `Bearer ADMIN_TOKEN` | one pass of the first-party archive backfill — `scripts/reading-archive.mjs` loops it until caught up |

`/ingest` accepts `url` or `id`, allows any origin, and is never cached. Saving a url as a `link`
that already exists as an article (or vice versa) **moves** it rather than duplicating it.

## Setup

```bash
npm install

# 1. Hardcover token — https://hardcover.app/account/api (valid one year).
#    Also put it in the repo-root .env as HARDCOVER_TOKEN for the probe script.
npx wrangler secret put HARDCOVER_TOKEN

# 2. Database — paste database_id into wrangler.jsonc
npx wrangler d1 create cailinpitt-reading
npm run schema:remote
# On an existing DB, apply migrations in order instead: schema-v2 … schema-v8.
# schema-v6 adds the `links` table and `stats.links`; schema-v8 adds the first-party
# archive columns (archived_at, archive_attempts) — apply each *before* deploying the
# code that reads them (see RUNBOOK.md).

# 3. Tokens. Put the same values in the repo-root .env as INGEST_TOKEN and
#    READING_ADMIN_TOKEN — Cloudflare secrets are write-only, so .env is the
#    only place they can be read back from.
openssl rand -hex 24
npx wrangler secret put INGEST_TOKEN
npx wrangler secret put ADMIN_TOKEN

npm run deploy
```

Then set `VITE_READING_API` at build time (defaults to `https://reading.cailinpitt.com`).

`INGEST_TOKEN` is separate from `ADMIN_TOKEN` on purpose: it lives on a phone and inside a
bookmarklet, and all it can do is add an article.

## Saving an article or a link

```bash
curl -sX POST https://reading.cailinpitt.com/ingest \
  -H "authorization: Bearer $INGEST_TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://arstechnica.com/...","note":"optional"}'          # → articles

curl -sX POST https://reading.cailinpitt.com/ingest \
  -H "authorization: Bearer $INGEST_TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://opusfived.dev/","kind":"link"}'                   # → links
```

One path, three verbs, all keyed by the url you shared (tracking params and all —
canonicalized away before hashing), so you never need an id:

| Verb | Body | Does |
|---|---|---|
| `POST` | `{"url": "…", "note": "…", "kind": "link"}` | save it. `kind` defaults to `article` |
| `PATCH` | `{"url": "…", "note": "…", "append": true}` | set or extend the note |
| `PATCH` | `{"url": "…", "kind": "link"}` | move it to that table (article ⇄ link) |
| `DELETE` | `{"url": "…"}` | remove it from whichever table has it |

`PATCH` with `"note": ""` clears a note; `"append": true` adds to the existing one rather than
replacing it. All three also take `{"id": "…"}`.

Saving a url twice is a no-op *except* for the note — an explicit note is always written, and the
response says `noted: true`. Saving it as the other `kind` moves the row (and returns `moved:
true`) rather than making a second copy.

Deleting leaves the mirrored image in R2 on purpose: keys are content-addressed, so re-saving
reuses the object, and `prune-r2.mjs` never touches this prefix.

`/ingest` allows **any** origin. The bookmarklet runs in the page context of whatever article is
open, so an allowlist can't work — the token is the security boundary.

### iOS / macOS share sheet

Shortcuts, all built the same way: Shortcuts → new shortcut → **Get Contents of URL**, then
in settings enable **Show in Share Sheet** accepting *URLs* and *Safari web pages*. Each gets
`authorization` = `Bearer <INGEST_TOKEN>` as a header.

- **"Save to reading"** — URL `https://reading.cailinpitt.com/ingest`, method **POST**, Request
  Body **JSON**, key `url` = **Shortcut Input**.
- **"Save link"** — same, with a second JSON field `kind` = `link`.
- **"Remove from reading"** — same, method **DELETE** (works for a link too).
- **"Save to reading with note"** — three actions, in this order:

  ```
  1. Get URLs from Input          ← must be FIRST
  2. Ask for Text  "Note?"
  3. Get Contents of URL          url → URLs, note → Ask for Input
  ```

  > Order matters. Shortcuts defaults every action's input to the *previous action's output*, so
  > if **Ask for Input** sits above **Get URLs from Input**, that action hunts for a url inside the
  > note you typed, `url` arrives empty, and the API rejects the body. The variable picker doesn't
  > reliably offer "Shortcut Input", so rely on the default order.

### Desktop bookmarklets

New bookmark, one of these as the URL (substitute the token):

```js
// Save
javascript:(()=>{fetch('https://reading.cailinpitt.com/ingest',{method:'POST',headers:{'authorization':'Bearer INGEST_TOKEN_HERE','content-type':'application/json'},body:JSON.stringify({url:location.href})}).then(r=>r.json()).then(r=>alert(r.error||(r.stored?'Saved':'Already saved'))).catch(e=>alert('Failed: '+e))})()

// Save with a note (prompts; cancel saves without one)
javascript:(()=>{const n=prompt('Note?');fetch('https://reading.cailinpitt.com/ingest',{method:'POST',headers:{'authorization':'Bearer INGEST_TOKEN_HERE','content-type':'application/json'},body:JSON.stringify({url:location.href,note:n||''})}).then(r=>r.json()).then(r=>alert(r.error||(r.stored?'Saved':'Already saved'))).catch(e=>alert('Failed: '+e))})()

// Save as a link (compact list, no card art)
javascript:(()=>{fetch('https://reading.cailinpitt.com/ingest',{method:'POST',headers:{'authorization':'Bearer INGEST_TOKEN_HERE','content-type':'application/json'},body:JSON.stringify({url:location.href,kind:'link'})}).then(r=>r.json()).then(r=>alert(r.error||(r.moved?'Moved to links':r.stored?'Saved':'Already saved'))).catch(e=>alert('Failed: '+e))})()

// Remove
javascript:(()=>{if(!confirm('Remove from reading?'))return;fetch('https://reading.cailinpitt.com/ingest',{method:'DELETE',headers:{'authorization':'Bearer INGEST_TOKEN_HERE','content-type':'application/json'},body:JSON.stringify({url:location.href})}).then(r=>r.json()).then(r=>alert(r.error||'Removed')).catch(e=>alert('Failed: '+e))})()
```

## Design notes

### No KV, unlike the listening worker

That worker precomputes blobs into KV because it has ~100k scrobbles and a per-minute cron. This
one has a few hundred books and a few thousand articles, so every query in `src/store.ts` is a
small indexed scan and the bundle is built straight from D1 behind a 5-minute edge cache. KV here
would add staleness for nothing.

### Caching

| Layer | What | Lifetime |
|---|---|---|
| Browser | `cache-control: public, max-age=300` on every read endpoint | 5 min |
| Cloudflare edge | `caches.default`, keyed per path + variant | 5 min |
| R2 / images | `immutable, max-age=31536000`, content-addressed keys | 1 year |

The page is static HTML on GitHub Pages, so a `/reading` visit costs exactly **one** request.
`/books` and `/articles` are only fetched on "load older".

**Cost per bundle build** (per edge cache miss) is ~49 D1 rows: ~2 currently reading, 25 finished
books, 21 articles, 1 precomputed `stats` row. That number is **flat** — it doesn't grow with the
archive. Two fixes got it there:

- **Pagination, not full history.** The bundle used to carry every finished book. It's rebuilt per
  edge colo per TTL, so payload size multiplies by traffic — history is unbounded but the bundle
  must not be.
- **No `COUNT(*)` at runtime.** Totals were four subqueries scanning every finished book and
  article (~750 rows per build, rising forever). Now one precomputed `stats` row.

The binding free-tier constraint is Workers' **100k requests/day**, i.e. ~100k `/reading` visits —
the edge cache doesn't reduce that, since the Cache API runs *inside* the Worker. D1 reads only
matter above ~100k builds/day, which the TTL puts out of reach; `EDGE_TTL` is the lever if it ever
gets close. Writes are negligible.

### The subrequest budget

On the free plan an invocation gets **50 subrequests**, and R2/KV/D1 binding calls count alongside
`fetch()`. That shapes two things:

- `mirrorImage()` spends exactly **two** subrequests per image (one fetch, one R2 put) and never
  calls `head()` to test for an existing key. Callers avoid redundant work instead —
  `syncBooks()` reads the `cover_source → cover` map out of D1 first, so a steady-state sync makes
  no image subrequests at all.
- New covers are mirrored **`MIRROR_BUDGET` per run** (default 18); the rest are picked up next
  run and render a placeholder meanwhile. On Workers Paid (10,000 subrequests) raise it to 400+ in
  `wrangler.jsonc` and the library mirrors in one pass.

So a first sync of a few hundred books needs several passes — see [Backfilling
covers](#backfilling-covers).

### Books are replaced, not appended — but only when they changed

Hardcover is the source of truth and rows there can be edited or deleted, so `syncBooks()` does
`DELETE FROM books` + re-insert in a single atomic D1 batch. At this size that's cheaper and more
correct than diffing, and deletions/edits come free. Rows are per *read session*, so a re-read is
its own row. `ROWS_PER_INSERT` is 7 because D1 caps bound parameters at 100 and each row binds 13.

The catch is the cron is **hourly** and that replace rewrites every row — ~400 rows against five
indexes each — whether or not anything changed. That was ~100k D1 row-writes a day, the entire
free-tier budget, for a library that changes a few times a week. So the rebuild now runs only when
a SHA-256 of exactly what it would write (`libraryFingerprint()`, stored in `stats.library_hash`)
differs from last time. On an unchanged library the sync refreshes the totals row alone, and only
once a day (`STATS_MAX_AGE`), so a manual edit to `books` still reconciles. Steady-state writes:
near zero.

### Article & link metadata is retried, not one-shot

The `/ingest` fetch of a page's social card gets two tries — the honest UA, then
`Slackbot-LinkExpanding` (publishers that 403 an unknown agent usually allowlist link
unfurlers). Anything still missing a title is retried by `reenrich()` (`src/enrich.ts`), which
runs in parallel with the sync on the hourly cron — one pass over **both** `articles` and `links`
sharing a single `BATCH` and deadline, with backoff, up to `MAX_ATTEMPTS`. One cron, sharing the
~50-subrequest budget: the account is at the free-plan 5-trigger limit. `enriched_at` is the flag
in either table: null until a fetch produces a title. Links never mirror an image; otherwise the
two are treated the same. Beyond og:/twitter:, `metadata.ts` also reads JSON-LD
`headline`/`description` and, last, the first real `<p>`. It also counts the words across every
`<p>`, which the site turns into a reading time (hidden under 250 words, where a paywall teaser is
more likely than the article).

### Link rot

A new save also asks the Wayback Machine to capture the page (`waitUntil`, fire-and-forget).
After re-enrichment, the hourly cron runs `checkRot()` (`src/rot.ts`), which re-requests up to 3
urls, oldest-checked first. A healthy url is checked monthly and a failing one every 3 days. Only
404, 410, and connection or DNS errors count as failures. Blocks, 5xx, and timeouts count for
nothing either way. After `DEAD_AFTER` (2) consecutive failures the row is dead: the API sends
`dead: true` plus the closest Wayback snapshot as `archiveUrl` (looked up once, at that point),
and the site links the snapshot instead. A later successful check resets it. The same visit
fills in `words` for articles saved before word counts existed.

### First-party HTML archive

The Wayback Machine is a third party: it may never have captured a page, and a capture can be
pulled. So each saved page also gets a **first-party copy in R2** (`src/archive.ts`), and a dead
link goes to *that* before it goes to Wayback. The site's `savedHref` resolves a dead url as
first-party copy → Wayback snapshot → original.

- **Key** is `archive/reading/<id>.html` — the same `<id>` as the D1 row (a hash of the canonical
  url), so a copy survives a move between `articles` and `links` and a re-save reuses it. The
  original url and save date ride along in the object's `customMetadata`, so `GET /archive/<id>`
  can serve a copy whose row was deleted.
- **Capture** happens at save time (fire-and-forget from `/ingest`, `archiveAndMark`) and for the
  existing archive via `POST /archive` (`backfillArchive`). A page that is already dead falls back
  to the closest Wayback capture's **raw** HTML (`id_` = unmodified, no toolbar or rewritten urls).
- **Serving** (`serveArchive`) re-annotates the stored bytes on every request: a `<base>` so
  root-relative urls resolve against the original site, and a banner saying what this is and when
  it was saved. The annotation is string surgery, not a parser (`src/annotate.ts`) — a copy that
  resists the insertions is served as-is rather than dropped.
- **Attempts** are capped (`MAX_ARCHIVE_ATTEMPTS`, 3) so a permanently-dead page with no snapshot
  can't block the backfill; it drops out and the row falls back to the Wayback link, or shows as
  dead. `archived_at` is only sent by the read API for a dead row — a live page's copy is a backup,
  not a target.

### Search and stats

`?q=` is a `LIKE` over title, excerpt, note, and url rather than FTS5: at a few thousand rows a
filtered scan is cheap, each query is edge-cached, and there's no shadow table to keep in step
with ingest, moves, and deletes. `?site=` and the top-sites stat use `host`, a VIRTUAL generated
column (the canonical url's hostname minus `www.`), so nothing ever writes it. `/stats` reads
every timestamp once per build, so it has a 1-hour edge TTL rather than 5 minutes.

## Testing

### Books, without deploying

```bash
npm run reading:probe                     # from the repo root; needs HARDCOVER_TOKEN in .env
npm run reading:probe -- --json | head -40
```

Runs the *exact* queries `src/hardcover.ts` uses and prints what came back: counts by status, how
many have covers/authors/dates, what you're currently reading, the five most recently finished.
The fastest way to confirm the query shape — in particular that Hardcover's **max query depth of
3** is satisfied, why authors are fetched separately by `book_id` and joined locally rather than
through `user_books → book → contributions → author`.

### Books, into D1

Deploy, then drive the sync through `POST /sync`:

```bash
npm run reading:sync                  # from the repo root
```

Prints `{ books, rows, coversMirrored, coversRemaining }`. Use it to pick up a book you just
finished without waiting for 09:00 UTC. If `ADMIN_TOKEN` and `READING_ADMIN_TOKEN` in `.env`
drift, `/sync` returns 401 — re-put both.

Then look at what landed:

```bash
npx wrangler d1 execute cailinpitt-reading --remote \
  --command "SELECT COUNT(*) AS rows, COUNT(DISTINCT user_book_id) AS books,
             SUM(cover IS NOT NULL) AS with_cover FROM books"
```

> **Why not `wrangler dev --remote`?** It works but is fiddly: needs `--test-scheduled` before
> `/__scheduled` exists (without it the request just hangs), the custom domain must already be
> provisioned by a deploy, and the R2 binding needs `preview_bucket_name`. `npm run dev:remote`
> bundles those flags, but `POST /sync` against the deployed Worker is shorter and exercises the
> real thing.

`preview_bucket_name` deliberately points at the *same* bucket the site serves, since covers have
to land where they'll be read from. Safe because R2 keys here are a SHA-256 of the source url,
uploaded immutable — any run can only rewrite a key with identical bytes.

#### Backfilling covers

```bash
npm run reading:sync -- --covers    # from the repo root
```

Loops `POST /sync`, pacing at 6s between passes since each re-fetches the library and Hardcover
rate-limits at 60 requests/minute. `coversRemaining` counts down by `MIRROR_BUDGET` (18) per run,
so ~420 books needs a couple dozen passes. Stops when the remainder plateaus — some books have no
cover url on Hardcover at all and stay `cover = NULL` forever, rendering a placeholder. The probe
reports that count.

Confirm one landed:

```bash
npx wrangler d1 execute cailinpitt-reading --remote \
  --command "SELECT cover FROM books WHERE cover IS NOT NULL LIMIT 1"
curl -sI https://images.cailinpitt.com/images/reading/<hash>.jpg | head -1   # want: 200
```

### Articles

```bash
export INGEST_TOKEN=…
curl -sX POST https://reading.cailinpitt.com/ingest \
  -H "authorization: Bearer $INGEST_TOKEN" -H 'content-type: application/json' \
  -d '{"url":"https://arstechnica.com/some-article/","note":"testing"}' | jq

npx wrangler d1 execute cailinpitt-reading --remote \
  --command "SELECT url, title, site, image, note, read_at FROM articles ORDER BY read_at DESC LIMIT 5"
```

Worth checking:

- **Idempotency** — post the same link with `?utm_source=x` appended. Still one row, `stored:
  false`, original `read_at` kept: the id hashes the *canonical* url.
- **Authorization** — no header or a wrong token. 401, nothing stored.
- **A page with no OpenGraph tags** — row still created, `site` falls back to the hostname, card
  renders a placeholder.

`canonicalizeUrl` is exported from `src/canonical.ts` if you want to check the rules directly.

### Links

Same as articles with `-d '{"url":"…","kind":"link"}'`; the row lands in `links` (no `image`
column) and `stats.links` ticks up. Worth checking:

- **Move** — `POST` a url that already exists in `articles` with `"kind":"link"`. It leaves
  `articles`, appears in `links`, and the response says `moved: true`. `PATCH` it back with
  `"kind":"article"`.
- **Split existing articles** — `npm run reading:split-links` (repo root) dumps every article to
  `scripts/.reading-split.tsv` with a guessed `link`/`article` in column 1. Edit that column, then
  `npm run reading:split-links -- --apply` moves the `link` rows across. Idempotent.

```bash
npx wrangler d1 execute cailinpitt-reading --remote \
  --command "SELECT url, title, site, note, saved_at FROM links ORDER BY saved_at DESC LIMIT 5"
```

### Archive

```bash
npm run reading:archive              # from the repo root; one pass
npm run reading:archive -- --all     # keep going until nothing is left
```

Loops `POST /archive`, pacing at 6s between passes. Each pass archives up to a handful of
unarchived pages (oldest first, across articles and links), fetching the live page or, for one
that's already gone, the closest Wayback capture's raw HTML. A page that can't be archived — dead
with no snapshot, or persistently blocked — is retried a few passes, then left alone so it can't
block the rest; `--all` stops when the remainder is empty or stops shrinking. Needs
`READING_ADMIN_TOKEN` in `.env` (the Worker's `ADMIN_TOKEN` secret).

Confirm one landed:

```bash
npx wrangler d1 execute cailinpitt-reading --remote \
  --command "SELECT COUNT(*) AS archived FROM articles WHERE archived_at IS NOT NULL"
curl -sI https://reading.cailinpitt.com/archive/<id> | head -1   # want: 200
```

`annotateHtml` (the `<base>` + banner surgery) and the site's `savedHref` resolution are covered
by `tests/reading-archive.test.ts`.

## Terminal view

```bash
curl reading.cailinpitt.com     # color
curl reading.cailinpitt.com?T   # no color
```

A 72-column ANSI page. Dispatch rules match the listening worker's — see
[`worker-listening/README.md`](../worker-listening/README.md#terminal-view). Shows what you're
reading now (falling back to the last book finished, so the top is never blank between books),
this year and all-time counts, the last 8 books finished with ratings, the last 8 articles, and
the last 8 links — the two lists grouped by day.

The renderer copies the listening worker's helpers (`clip`, `fit`, `ink`, `stars`) rather than
sharing a module — the two Workers are separate packages with separate deploys, and a shared
package would couple them for ~60 lines of string padding.

## R2

Covers, social cards, and the first-party HTML archive are mirrored into the **same bucket the
photos use**, served from `images.cailinpitt.com`:

- `images/reading/` — covers and article social cards (content-addressed).
- `archive/reading/<id>.html` — the first-party copy of each saved page (keyed by row id).

`scripts/prune-r2.mjs` decides what to delete by reading the repo, and these objects are
referenced only from D1 — invisible from there. Its `PROTECTED_PREFIXES` guard lists
`images/reading/` and `archive/` for exactly that reason. **Do not remove it**: without it,
`npm run images:prune -- --delete` would wipe every cover and every archived page off the site.
