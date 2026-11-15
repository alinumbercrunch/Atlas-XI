# CLAUDE.md — Atlas XI

Operating notes for Claude Code in this repo. **Full product design & roadmap lives in [PLAN.md](PLAN.md)** —
read it for the _what/why_; this file is the _how_. Keep the two non-overlapping.

## One-liner

Scouting platform for the Morocco national team: surface players **eligible but not yet cap-tied**
(Moroccan by nationality/descent, **0 senior "A"-team caps**) and rank them with a fair,
minutes-weighted, league-adjusted rating. Two views: **Best XI** and **Browse & rank**.

## Stack & layout

- **Node.js, CommonJS** (`require` / `module.exports`) — not ESM yet. Config files are `.mjs`.
- `lib/` — shared helpers: `fetchWithHeaders.js`, `parseHtml.js`, `season.js` (current season from the date —
  rolls over July 1, `SEASON=2025|25/26` overrides; **never hardcode a season**), `userAgent.js` (Chrome UA), `env.js` (`envNumber`: validated numeric env vars — use it, never bare `Number(process.env.X)`).
- `scrapers/transfermarkt/` — fetch + cheerio. `parse.js` (profile/search parsers), `eligibility.js` (pure 3-state
  classifier), `client.js` (throttled `TransfermarktClient`, injectable `fetchImpl`), `discover.js` (Morocco most-valuable
  list, land_id=107, walked **per position** — one list is capped at 500 players, which cut off everyone < €200k;
  plus every **Botola squad** (`SQUAD_COMPETITIONS`) — the value lists skip players with **no market value**), `ingest.js` (upsert players + clubs), `competitions.js` (authoritative
  club→league map from TM competition pages, **every tracked league incl. Botola** — SofaScore spells clubs
  differently, e.g. "Fath Union Sport" vs TM "FUS Rabat", so match-derived mapping can't label TM clubs; `npm run tm:clubs`), `run.js` (orchestrator, `npm run tm:discover`),
  `__fixtures__/` (real saved TM pages).
- `scrapers/sofascore/` — **Playwright**. `client.js` (`SofascoreClient`), `parse.js` (search/events/stats),
  `match.js` (accent-aware name+club matcher), `ingest.js` (matches + player_match_stats), `run.js`
  (`npm run sofa:stats`), `images.js` (`sofa:images`), `history.js` (per-season aggregates → `player_season_stats`,
  `npm run sofa:history`), `verify.js` (Phase 0 proof), `__fixtures__/` (saved JSON)
- `scrapers/wikimedia/photos.js` — free-licensed player photos (`npm run photos`, ETL stage `photos`): Wikidata
  Transfermarkt ID (P2446) → photo (P18) → Commons licence/author; only CC0/PD/CC BY/CC BY-SA kept, credited
  (`player_photos` table, files in `web/public/photos/`). Wikimedia policy: honest User-Agent with contact, ~1 req/s.
  **Switched off for now** (photo quality): opt-in stage, shown only with `ATLAS_FREE_PHOTOS=1`; public site =
  initials. Never publish SofaScore/Transfermarkt photos (agency-licensed; reuse forbidden).
- `db/` — SQLite via `better-sqlite3`: `schema.sql`, `index.js` (`getDb`/`initSchema`, in-memory via `:memory:`;
  `initSchema` also runs the **column migration** — new columns go in its `ADDED_COLUMNS`, since `CREATE TABLE IF
NOT EXISTS` never alters an existing DB), `matchStats.js` (**single source** for the ~30 detailed per-match stat
  columns: drives migration, parser, ingest; `has_detail` 1/0/NULL = detailed/basic-coverage/not-collected),
  `leagues.js` (16-division data + SofaScore tournament ids), `seed.js` (idempotent).
- `rating/` — `score.js` (pure fair-score math + Best XI assignment), `run.js` (`npm run rate`: map matches→leagues,
  compute `player_scores`, Best XI). Cups excluded (league matches only); min-minutes gate 450.
- `etl/` — `run.js` (`npm run etl`): chains discover → stats → rate on one DB, idempotent, injectable stages.
- `web/` — Astro static site reading SQLite at build time. **Bilingual (EN at `/`, FR at `/fr/`)** via Astro i18n +
  `src/lib/i18n.js` (string dictionary + `useT(lang)` + `localePath`); language toggle in Base. Page bodies live in
  `src/components/*View.astro` (BestXI/Browse/About/PlayerDetail), each taking a `lang` prop; thin route wrappers in
  `pages/` and `pages/fr/` (player routes keep `getStaticPaths`). `src/lib/db.js` (read-only), `queries.js` (pure-SQL,
  incl. `getPlayer`/`getScoredPlayerIds`/`getPlayerSeasons`), `avatar.js`, `chart.js` (pure SVG geometry). Player page
  has `FormChart.astro` (this-season form: minutes=dot radius, baseline+avg lines, ≥6 league matches) and
  `CareerChart.astro` (multi-season fair-score line from `player_season_stats`, ≥2 seasons). `stats.js` (pure:
  stat defs + per-position picks, per-90/%; player "Key stats" card + Browse "Sort by"; current season read from
  `seasons.is_current`, never a constant). Reusable `.info` tooltip
  in Base. `npm run web:dev` / `web:build`.
  Note: player/club/country names come from the data (not translated); UI chrome is.
- SQLite data is regenerable by the scrapers → **git-ignored** (`*.sqlite`, `data/`).

## Commands

```bash
npm install && npx playwright install chromium   # first-time setup
npm run verify:sofascore                          # proves the SofaScore pipeline
npm run db:seed                                   # create+seed SQLite (leagues + current season)
npm test            # Vitest      (test:watch, test:coverage)
npm run lint        # ESLint      (npm run lint:fix to autofix)
npm run format      # Prettier    (npm run format:check to verify)
npm run nightly     # ETL + site build (what the scheduled task runs)
```

**Nightly refresh (Windows):** `powershell -ExecutionPolicy Bypass -File scripts\register-nightly.ps1`
registers the "Atlas XI nightly" scheduled task (daily 13:00 — a time the PC is usually on; current user; a missed run starts on wake), logging to
`data\logs\nightly.log`. The scrapers' own gates (cooldown, budget, weekly discovery, recheck windows) keep each
run small, so it is safe to run daily.

**Public site:** https://atlas-xi.pages.dev (Cloudflare Pages project `atlas-xi`). `npm run deploy` builds with
`ATLAS_PUBLIC=1` into `web/dist-public` (free Commons photos or initials — never SofaScore's: copyright), prunes
Commons photos no page shows (every shown one is credited on its player page + About), refuses to upload SofaScore
photos or uncredited/non-image files, then runs `wrangler pages deploy`; `-- --dry-run` verifies only. Needs a one-time
`npx wrangler login` on the machine. Gotcha: wrangler 4.15x delegates `pages` commands to Workers; creating the
project needed `pages project create --force` once — don't pass `--force` to later commands.
**Security headers** live in `web/public/_headers` (strict CSP: `'self'` only, no `'unsafe-inline'`; HSTS, DENY
framing, Permissions-Policy, no CORS). So **never add inline `<script>`/`<style>`/`style=`/`on*=`** — use Astro
`<script>` (bundled) and component `<style>`; `astro.config.mjs` forces both into files
(`inlineStylesheets: "never"`, `assetsInlineLimit: 0`). The deploy guard rejects builds that break this.

## Engineering standards (apply to EVERY feature)

1. **Clean, efficient syntax** — readable, idiomatic, no cleverness for its own sake. Match the surrounding style.
2. **No redundancy / duplication** — reuse `lib/` helpers and existing code; extract shared logic instead of copy-pasting.
3. **Safeguards & edge cases** — scrapers hit messy/inconsistent HTML & JSON. Validate inputs; handle missing/malformed
   fields, empty results, network failures, timeouts, and rate limits. Fail loudly with useful messages, never silently.
4. **Iterate to confirm** — actually run the code/tests and observe real behavior before calling it done. Don't assume.
5. **Test every feature** — **Vitest**. Unit-test pure logic (e.g. the rating engine) with real numbers; test parsers
   against **saved fixtures** (`__fixtures__/`), not live network. Keep unit tests fast and deterministic.

## Critical gotchas

- **SofaScore is Cloudflare-protected** — plain `fetch`/axios returns **403**. The only working access is
  **Playwright**: navigate headless Chromium _straight at the API URL_ and `JSON.parse(document.body.innerText)`.
  Verified endpoints + the pattern are in `scrapers/sofascore/verify.js` and PLAN.md §4.
  Map players by **name** via `/search/all?q=` (no pre-known IDs needed).
- **Transfermarkt works with plain fetch** — use `lib/fetchWithHeaders.js` + `lib/parseHtml.js`, not Playwright.
  Discovery runs **at most weekly** (`schema_meta.tm_discovered_at`); new players get a profile fetch, known ones
  are updated from the list (club, value) and re-fetch their profile only when > 14 days old (≤ 400/run). A
  profile page has **no club** — only list/squad stubs do, so never refresh profiles outside a discovery pass. A
  squad row's club column is the club a player joined _from_; the club comes from the competition page. A
  persistent 403/429 → `TransfermarktStopError` stops the run (`fetchWithHeaders` errors carry `err.status`).
- **SofaScore API host is `www.sofascore.com/api/v1`** — `api.sofascore.com` answers 403 (Varnish JSON) since
  ~Oct 2026. A 403 _JSON_ body is SofaScore refusing, not a Cloudflare challenge. **Photos come from
  `img.sofascore.com`** (the www host refuses them).
- Stay low-profile with SofaScore (all in `client.js` / `run.js`): real-engine Chrome UA (no "HeadlessChrome", no
  stale pinned version), **2–4 s jittered throttle + a 30–90 s pause every 30–60 requests**, one reused browser
  context + persisted session (`data/sofa-session.json`), long cooldown on 429, **per-run budget**
  (`SOFA_MAX_REQUESTS`, default 1200), and a **persistent 403/429 throws `SofascoreStopError` → the whole run
  stops** and writes `data/sofa-cooldown.json`: **no data-API request for 6 h** (`SOFA_COOLDOWN_HOURS`).
  (~1,200 requests at ~1.5 s each got us refused, Oct 2026.) Stats runs are **incremental**: players with a league
  match in the last 30 days are rechecked after `RECHECK_HOURS` (20), others every 72 h, unmatched weekly, stalest
  first; event pages stop at stored matches / season start; only matches `onBenchMap` flags as unused-sub are
  skipped (an empty `statisticsMap` entry is not proof). An up-to-date player costs **1 request**. `FORCE=1`
  re-fetches everything (ETL passes it to discover + stats).
- SofaScore covers the Botola, so the official-Botola-site fallback is likely unnecessary (contingency only).

## Conventions

- Code must pass **ESLint + Prettier** (double quotes, semicolons, trailing commas, 100-col). A **Husky
  pre-commit** runs lint-staged, so keep committed code clean or the hook will reformat/block it.
- **Never commit** `node_modules/` or `*.sqlite` (already git-ignored — keep it that way).
- Commit trailer: `Co-Authored-By: Claude Opus 4.8 (1M context) <noreply@anthropic.com>`.
- **Astro** lives in `web/` (ESM); eslint-plugin-astro + prettier-plugin-astro are wired in. `web/**/*.js` is ESM
  (own eslint block); repo root stays CommonJS. `web/dist` + `web/.astro` are git-ignored.

## Maintenance

**After each feature, update this file if anything changed** — new commands, conventions, gotchas, or the
Status line below. Keep it current so it stays trustworthy; don't let it drift from reality.

## Status

**All 6 phases ✅** — SofaScore access · schema+seed · TM discovery+eligibility · SofaScore stats · rating engine+Best XI ·
ETL orchestration · Astro frontend (Best XI + Browse). Plus: auto season rollover, detailed position stats
(player card + Browse sort), low-profile incremental scraping, per-match made/total columns in the match log, value-independent TM discovery (incl. Botola squads: players without a market value), public site on Cloudflare Pages with strict security headers and credited Wikimedia Commons photos. 199 tests. Tooling: ESLint, Prettier, Husky, Vitest.
**Run it:** `npm run etl` (populate: discover → stats → history → clubmap → rate → images → photos) → `npm run web:build` (or `web:dev`).
Browse labels a player by his **current club's league** (TM competition map); score still reflects actual minutes.
**v1 is feature-complete.** Likely next work: a full data populate (long scrape), tuning coefficients/baseline/K,
club→league mapping, SSR API endpoints if live data is wanted, deploy.
Facts: TM Morocco list = land_id=107; SofaScore stats = rating/minutesPlayed/goals/goalAssist + detailed stats
(`db/matchStats.js`); season from `lib/season.js` (26/27 as of Oct 2026);
SofaScore tournament ids seeded in leagues; cups excluded from ratings; Best XI min-minutes gate 450.
