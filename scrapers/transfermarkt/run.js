// Phase 2 orchestrator: discover Moroccan-eligible candidates on Transfermarkt,
// enrich each profile, classify eligibility (honoring overrides), and upsert to SQLite.
//
// Low-profile by design: discovery (~40 list pages, one list per position, plus ~17
// Botola pages for the players without a market value, whom the lists skip) runs at most
// weekly. New players get their profile fetched; known players are updated from the
// list (club, market value) and only re-fetch their profile (caps → eligibility) once
// it is PROFILE_MAX_AGE_DAYS old, stalest first, capped per run. A persistent 403/429
// stops the run.
//
// Usage:  node scrapers/transfermarkt/run.js
//   env MAXPAGES=N  limit pages per position list (25 players/page)
//   env LIMIT=N     limit how many profiles to fetch (default all due)
//   env FORCE=1     run discovery now and refresh every profile
const { getDb, initSchema } = require("../../db");
const { seed } = require("../../db/seed");
const { TransfermarktClient, TransfermarktStopError } = require("./client");
const { discoverByNation, discoverBySquads, MOROCCO_LAND_ID } = require("./discover");
const { classifyEligibility } = require("./eligibility");
const { ingestPlayer, findOrCreateClub } = require("./ingest");
const { envNumber } = require("../../lib/env");

const DAY = 86400e3;
const DISCOVER_EVERY_DAYS = 7;
const PROFILE_MAX_AGE_DAYS = 14;
const MAX_PROFILE_REFRESH = 400; // stale profiles re-fetched per run (new players: no cap)
const META_KEY = "tm_discovered_at";

function loadOverrides(db) {
  const map = new Map();
  const rows = db
    .prepare("SELECT transfermarkt_id, action FROM overrides WHERE transfermarkt_id IS NOT NULL")
    .all();
  for (const r of rows) map.set(String(r.transfermarkt_id), { action: r.action });
  return map;
}

// Split a discovery pass into profiles to fetch (every new player, then known players
// whose profile is stale — stalest first, capped) and list-only updates (the rest).
// `known` maps tmId -> the profile's updated_at. Pure, for testing.
function planEnrichment(stubs, known, { now = Date.now(), force = false, maxRefresh } = {}) {
  const cutoff = new Date(now - PROFILE_MAX_AGE_DAYS * DAY).toISOString();
  const fresh = [];
  const stale = [];
  const listOnly = [];
  for (const stub of stubs) {
    const at = known.get(stub.tmId);
    if (at === undefined) fresh.push(stub);
    else if (force || !at || at < cutoff) stale.push({ stub, at: at || "" });
    else listOnly.push(stub);
  }
  stale.sort((a, b) => a.at.localeCompare(b.at));
  const refresh = force ? stale : stale.slice(0, maxRefresh ?? MAX_PROFILE_REFRESH);
  listOnly.push(...stale.slice(refresh.length).map((s) => s.stub));
  return { profiles: [...fresh, ...refresh.map((s) => s.stub)], listOnly };
}

// Keep known players' club + market value current from the list, without a request.
function applyListUpdates(db, stubs) {
  const update = db.prepare(
    `UPDATE players SET club_id = COALESCE(?, club_id), market_value = COALESCE(?, market_value)
     WHERE transfermarkt_id = ?`,
  );
  db.transaction(() => {
    for (const s of stubs) {
      update.run(findOrCreateClub(db, s.clubName), s.marketValue ?? null, s.tmId);
    }
  })();
  return stubs.length;
}

async function run({
  maxPages = Infinity,
  limit = Infinity,
  force = false,
  db = null,
  client = null,
  now = Date.now(),
} = {}) {
  const ownsDb = !db;
  db = db || initSchema(getDb());
  seed(db); // ensure leagues/season are present

  const last = db.prepare("SELECT value FROM schema_meta WHERE key = ?").get(META_KEY)?.value;
  const nextDue = last ? Date.parse(last) + DISCOVER_EVERY_DAYS * DAY : 0;
  if (!force && nextDue > now) {
    console.log(
      `[tm] discovery ran ${last.slice(0, 10)}; next due ${new Date(nextDue).toISOString().slice(0, 10)} — skipping (FORCE=1 to run now)`,
    );
    if (ownsDb) db.close();
    return { skipped: true };
  }

  client = client || new TransfermarktClient();
  const overrides = loadOverrides(db);
  const counts = { eligible: 0, review: 0, excluded: 0, failed: 0, listUpdated: 0 };
  try {
    console.log("[tm] discovering Moroccan-eligible candidates (one list per position)…");
    const nation = await discoverByNation(client, {
      landId: MOROCCO_LAND_ID,
      maxPages,
      onProgress: (pos, page, n) => console.log(`[tm]   position ${pos} page ${page} — ${n}`),
    });
    console.log("[tm] walking Botola squads (players without a market value)…");
    const squads = await discoverBySquads(client, {
      onProgress: (code, club, n) => console.log(`[tm]   ${code} ${club} — ${n}`),
    });
    // De-duplicate by tmId; a squad stub wins, its club being the squad's own.
    const stubs = [...new Map([...nation.stubs, ...squads.stubs].map((s) => [s.tmId, s])).values()];
    const failed = [...nation.failedPositions, ...squads.failed];

    const known = new Map(
      db
        .prepare("SELECT transfermarkt_id, updated_at FROM players")
        .all()
        .map((r) => [r.transfermarkt_id, r.updated_at]),
    );
    let { profiles, listOnly } = planEnrichment(stubs, known, { now, force });
    if (profiles.length > limit) profiles = profiles.slice(0, limit);
    counts.listUpdated = applyListUpdates(db, listOnly);

    console.log(`[tm] ${stubs.length} candidates; fetching ${profiles.length} profiles…`);
    let done = 0;
    for (const stub of profiles) {
      try {
        const profile = await client.fetchProfile(stub.slug, stub.tmId);
        const eligibility = classifyEligibility({ ...profile, override: overrides.get(stub.tmId) });
        ingestPlayer(db, { stub, profile, eligibility });
        counts[eligibility.status] += 1;
      } catch (err) {
        if (err instanceof TransfermarktStopError) throw err;
        counts.failed += 1;
        console.warn(`[tm]   ! ${stub.name} (${stub.tmId}) failed: ${err.message.split("\n")[0]}`);
      }
      if (++done % 25 === 0) console.log(`[tm]   ${done}/${profiles.length} profiles…`);
    }
    if (failed.length) {
      counts.incomplete = failed; // discovery stays due, so the next run retries
    } else {
      db.prepare(
        `INSERT INTO schema_meta (key, value) VALUES (?, ?)
         ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      ).run(META_KEY, new Date(now).toISOString());
    }
  } catch (err) {
    if (!(err instanceof TransfermarktStopError)) throw err;
    counts.stopped = "blocked"; // what's stored is kept; discovery stays due next run
    console.error(`[tm] ✋ STOPPED: ${err.message}`);
  }

  console.log("[tm] done:", JSON.stringify(counts));
  if (ownsDb) db.close();
  return counts;
}

module.exports = { run, loadOverrides, planEnrichment, applyListUpdates };

if (require.main === module) {
  const maxPages = envNumber("MAXPAGES", Infinity);
  const limit = envNumber("LIMIT", Infinity);
  const force = process.env.FORCE === "1";
  run({ maxPages, limit, force }).catch((e) => {
    console.error("[tm] fatal:", e);
    process.exit(1);
  });
}
