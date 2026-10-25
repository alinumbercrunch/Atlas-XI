const { getDb, initSchema } = require("./index");
const { LEAGUES } = require("./leagues");
const { currentSeason } = require("../lib/season");

// The season Atlas XI ranks by default (PLAN.md §3) — derived from the date.
const CURRENT_SEASON = currentSeason();

// Idempotent seed: upserts the fixed leagues + current season (and demotes any
// previous one). Safe to re-run (re-running updates coefficients/labels if changed).
function seed(db) {
  const upsertLeague = db.prepare(`
    INSERT INTO leagues (id, name, country, country_code, tier, coefficient, sofascore_tournament_id)
    VALUES (@id, @name, @country, @countryCode, @tier, @coefficient, @sofascoreTournamentId)
    ON CONFLICT(id) DO UPDATE SET
      name = excluded.name,
      country = excluded.country,
      country_code = excluded.country_code,
      tier = excluded.tier,
      coefficient = excluded.coefficient,
      sofascore_tournament_id = excluded.sofascore_tournament_id
  `);
  const upsertSeason = db.prepare(`
    INSERT INTO seasons (id, label, start_year, is_current)
    VALUES (@id, @label, @startYear, 1)
    ON CONFLICT(id) DO UPDATE SET
      label = excluded.label,
      start_year = excluded.start_year,
      is_current = excluded.is_current
  `);

  const demoteSeasons = db.prepare("UPDATE seasons SET is_current = 0 WHERE id != ?");

  const run = db.transaction(() => {
    for (const league of LEAGUES) upsertLeague.run(league);
    upsertSeason.run(CURRENT_SEASON);
    demoteSeasons.run(CURRENT_SEASON.id);
  });
  run();

  return { leagues: LEAGUES.length, season: CURRENT_SEASON.label };
}

module.exports = { seed, CURRENT_SEASON };

// CLI: `node db/seed.js` (or `npm run db:seed`) — initializes schema + seeds.
if (require.main === module) {
  const db = getDb();
  initSchema(db);
  const res = seed(db);
  console.log(`[seed] leagues: ${res.leagues}, current season: ${res.season} ✅`);
  db.close();
}
