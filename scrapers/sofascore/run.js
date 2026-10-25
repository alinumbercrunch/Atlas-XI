// Phase 3 orchestrator: for each eligible player, resolve a SofaScore id, pull
// current-season per-match rating, minutes and detailed stats into player_match_stats.
//
// Low-profile by design — a routine refresh only requests what is new:
//   - players checked in the last RECHECK_HOURS are skipped; players without a league
//     match in the last month only every INACTIVE_RECHECK_HOURS; unmatched weekly;
//   - event pages are walked newest-first and stop at already-stored matches or the
//     season start; flagged unused-sub appearances are skipped without a stats request;
//   - a refusal (403/429) or the request budget stops the run (see client.js).
//
// Usage:  node scrapers/sofascore/run.js
//   env LIMIT=N              cap how many players to process
//   env SEASON=2025|25/26    season to fetch (default: current, from the date)
//   env INCLUDE_ALL=1        process all players, not just eligible/review (debug)
//   env FORCE=1              re-fetch everything, ignoring stored rows and recheck window
//   env RECHECK_HOURS=N      skip players checked more recently (default 20)
//   env SOFA_MAX_REQUESTS=N  per-run request budget (default 1200)
const { getDb, initSchema } = require("../../db");
const { seed, CURRENT_SEASON } = require("../../db/seed");
const { SofascoreClient, SofascoreStopError, handleStop } = require("./client");
const { envNumber } = require("../../lib/env");
const { parseSearchPlayers, parseEvents, parseMatchStats, filterSeason } = require("./parse");
const { pickBestMatch } = require("./match");
const { upsertMatch, upsertPlayerMatchStat } = require("./ingest");

const RECHECK_HOURS = envNumber("RECHECK_HOURS", 20);
const INACTIVE_RECHECK_HOURS = 72; // no league minutes lately: every ~3 days is plenty
const UNMATCHED_RECHECK_HOURS = 24 * 7; // name search rarely changes its answer
const ACTIVE_WINDOW_DAYS = 30;
const MAX_EVENT_PAGES = 4; // ~30 events/page — a full season even for a busy player

function eligiblePlayers(db, { includeAll = false, force = false, now = Date.now() } = {}) {
  const hoursAgo = (h) => new Date(now - h * 3600e3).toISOString();
  const status = includeAll ? "1" : "p.eligibility_status IN ('eligible', 'review')";
  const due = force
    ? "1"
    : `(p.stats_checked_at IS NULL OR p.stats_checked_at <
         CASE
           WHEN p.sofascore_id IS NULL THEN @unmatchedCutoff
           WHEN EXISTS (SELECT 1 FROM player_match_stats s JOIN matches m ON m.id = s.match_id
                        WHERE s.player_id = p.id AND m.league_id IS NOT NULL
                          AND m.match_date >= @activeSince) THEN @cutoff
           ELSE @inactiveCutoff
         END)`;
  return db
    .prepare(
      `SELECT p.id, p.name, p.sofascore_id, p.transfermarkt_id, p.stats_checked_at,
              c.name AS club_name
       FROM players p LEFT JOIN clubs c ON c.id = p.club_id
       WHERE ${status} AND ${due}
       ORDER BY p.stats_checked_at IS NOT NULL, p.stats_checked_at, p.market_value DESC`,
    )
    .all({
      cutoff: hoursAgo(RECHECK_HOURS),
      inactiveCutoff: hoursAgo(INACTIVE_RECHECK_HOURS),
      unmatchedCutoff: hoursAgo(UNMATCHED_RECHECK_HOURS),
      activeSince: hoursAgo(ACTIVE_WINDOW_DAYS * 24).slice(0, 10), // match_date is YYYY-MM-DD
    });
}

// Resolve (and cache) a player's SofaScore id from name + club.
async function resolveSofascoreId(db, client, player) {
  if (player.sofascore_id) return player.sofascore_id;
  const results = parseSearchPlayers(await client.searchAll(player.name));
  const match = pickBestMatch(results, { name: player.name, clubName: player.club_name });
  if (!match) return null;
  db.prepare("UPDATE players SET sofascore_id = ? WHERE id = ?").run(match.id, player.id);
  return match.id;
}

// The season's events this player actually played and we still need, paging back
// (newest first) only as far as necessary: stop at the season start, at a stored
// match (older ones are stored too, once the player has had one complete pass), or
// when SofaScore has no more pages.
async function eventsToFetch(client, sofaId, { isStored, trustStored, seasonYear }) {
  const todo = [];
  for (let page = 0; page < MAX_EVENT_PAGES; page++) {
    const json = await client.playerEvents(sofaId, page);
    const events = parseEvents(json);
    let reachedStored = false;
    for (const ev of filterSeason(events, seasonYear)) {
      if (ev.unusedSub) continue; // flagged unused sub — nothing to fetch
      if (isStored(ev.id)) reachedStored = true;
      else todo.push(ev);
    }
    const reachedSeasonStart = events.some(
      (e) => e.startTimestamp && e.startTimestamp < CURRENT_SEASON.startTimestamp,
    );
    if (!json?.hasNextPage || !events.length || reachedSeasonStart) break;
    if (reachedStored && trustStored) break;
  }
  return todo;
}

async function run({ limit = Infinity, includeAll = false, force = false, db = null } = {}) {
  const ownsDb = !db;
  db = db || initSchema(getDb());
  seed(db); // ensure the current season exists (matches reference it)
  const client = new SofascoreClient();

  // Incremental: a match counts as stored once fetched by the detail-aware scraper, so
  // rows from before detailed stats were collected get re-fetched (current season).
  const hasStat = db.prepare(
    `SELECT 1 FROM player_match_stats s JOIN matches m ON m.id = s.match_id
     WHERE s.player_id = ? AND m.sofascore_event_id = ? AND s.has_detail IS NOT NULL`,
  );
  const markChecked = db.prepare("UPDATE players SET stats_checked_at = ? WHERE id = ?");

  let players = eligiblePlayers(db, { includeAll, force });
  if (players.length > limit) players = players.slice(0, limit);
  console.log(`[sofa] ${players.length} players due (season ${CURRENT_SEASON.short})…`);

  const counts = { matched: 0, unmatched: 0, statRows: 0, failed: 0, requests: 0 };
  try {
    for (const player of players) {
      try {
        const sofaId = await resolveSofascoreId(db, client, player);
        if (!sofaId) {
          counts.unmatched += 1;
          markChecked.run(new Date().toISOString(), player.id);
          console.warn(`[sofa]   ? no match: ${player.name}`);
          continue;
        }
        counts.matched += 1;

        const events = await eventsToFetch(client, sofaId, {
          isStored: (eventId) => !force && !!hasStat.get(player.id, eventId),
          trustStored: !!player.stats_checked_at,
          seasonYear: CURRENT_SEASON.short,
        });
        for (const ev of events) {
          const stats = parseMatchStats(await client.matchStats(ev.id, sofaId));
          if (!stats || stats.minutes == null) continue; // didn't feature
          const matchId = upsertMatch(db, ev, { seasonId: CURRENT_SEASON.id });
          upsertPlayerMatchStat(db, { playerId: player.id, matchId, ...stats });
          counts.statRows += 1;
        }
        markChecked.run(new Date().toISOString(), player.id);
        if (events.length) console.log(`[sofa]   ${player.name}: +${events.length} matches`);
      } catch (err) {
        if (err instanceof SofascoreStopError) throw err;
        counts.failed += 1;
        console.warn(`[sofa]   ! ${player.name} failed: ${err.message.split("\n")[0]}`);
      }
    }
  } catch (err) {
    // Keep what we stored: the next run resumes with the least-recently checked players.
    if (!handleStop(err, counts, "sofa")) throw err;
  } finally {
    counts.requests = client.requests;
    await client.close();
  }

  console.log("[sofa] done:", JSON.stringify(counts));
  if (ownsDb) db.close();
  return counts;
}

module.exports = { run, eligiblePlayers, resolveSofascoreId, eventsToFetch };

if (require.main === module) {
  const limit = envNumber("LIMIT", Infinity);
  const includeAll = process.env.INCLUDE_ALL === "1";
  const force = process.env.FORCE === "1";
  run({ limit, includeAll, force }).catch((e) => {
    console.error("[sofa] fatal:", e);
    process.exit(1);
  });
}
