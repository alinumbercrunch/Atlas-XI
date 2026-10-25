// Pure parsers for SofaScore JSON. No network here — tested against saved fixtures.
const { DETAIL_STATS, COVERAGE_KEY } = require("../../db/matchStats");

// A numeric stat, or 0 when SofaScore omits it (it drops many zero-valued fields).
function num(v) {
  const n = Number(v);
  return v != null && Number.isFinite(n) ? n : 0;
}

function parseSearchPlayers(json) {
  const results = (json && json.results) || [];
  return results
    .filter((r) => r.type === "player" && r.entity)
    .map((r) => ({
      id: r.entity.id,
      name: r.entity.name,
      team: r.entity.team?.name || null,
      teamId: r.entity.team?.id || null,
    }));
}

// A player's recent events. `minutes` comes from the response's statisticsMap (null
// when absent); `unusedSub` is true only when onBenchMap flags the player as an unused
// substitute with no minutes — the one case where the stats request can be skipped.
// (An empty statisticsMap entry alone is not proof: coverage varies by competition.)
function parseEvents(json) {
  const events = (json && json.events) || [];
  const statsMap = json?.statisticsMap;
  const benchMap = json?.onBenchMap;
  return events.map((e) => ({
    id: e.id,
    startTimestamp: e.startTimestamp || null,
    date: e.startTimestamp ? new Date(e.startTimestamp * 1000).toISOString().slice(0, 10) : null,
    home: e.homeTeam?.name || null,
    homeId: e.homeTeam?.id || null,
    away: e.awayTeam?.name || null,
    awayId: e.awayTeam?.id || null,
    tournamentName: e.tournament?.name || null,
    uniqueTournamentId: e.tournament?.uniqueTournament?.id || null,
    seasonYear: e.season?.year || null,
    minutes: statsMap?.[e.id]?.minutesPlayed != null ? num(statsMap[e.id].minutesPlayed) : null,
    unusedSub: benchMap?.[e.id] === true && !(statsMap?.[e.id]?.minutesPlayed > 0),
  }));
}

// Player's stat line for one match. Returns null if the player didn't feature.
// `detail` holds every DETAIL_STATS column (db/matchStats.js), keyed by column name,
// or is null when SofaScore has only basic coverage of the match.
function parseMatchStats(json) {
  const s = json && json.statistics;
  if (!s) return null;
  const detail =
    COVERAGE_KEY in s
      ? Object.fromEntries(
          DETAIL_STATS.map((f) => [
            f.column,
            f.optional && s[f.key] == null ? null : num(s[f.key]),
          ]),
        )
      : null;
  return {
    rating: s.rating != null ? Number(s.rating) : null,
    minutes: s.minutesPlayed != null ? Number(s.minutesPlayed) : null,
    goals: num(s.goals),
    assists: num(s.goalAssist),
    detail,
  };
}

// Keep only events from a given season (SofaScore's short year form, e.g. "25/26").
function filterSeason(events, seasonYear) {
  return events.filter((e) => e.seasonYear === seasonYear);
}

module.exports = { parseSearchPlayers, parseEvents, parseMatchStats, filterSeason };
