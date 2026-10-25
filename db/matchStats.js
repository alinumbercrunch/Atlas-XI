// Detailed per-match stats kept from SofaScore's /event/{id}/player/{id}/statistics
// payload (the same response that carries rating + minutes, so no extra requests).
// Single source of truth: drives the DB columns (db/index.js migration), the parser
// and the ingest. `key` is SofaScore's field name; an absent key means 0 for that
// match, except `optional` stats where absence means unknown (stored NULL).
//
// Not every competition has detailed coverage (some return only goals/minutes), so
// player_match_stats.has_detail records it per row: 1 = detailed, 0 = basic coverage
// only (detail columns NULL), NULL = fetched before detailed stats were collected.
const DETAIL_STATS = [
  // duels & defending
  { column: "duels_won", key: "duelWon" },
  { column: "duels_lost", key: "duelLost" },
  { column: "aerials_won", key: "aerialWon" },
  { column: "aerials_lost", key: "aerialLost" },
  { column: "tackles", key: "totalTackle" },
  { column: "tackles_won", key: "wonTackle" },
  { column: "interceptions", key: "interceptionWon" },
  { column: "clearances", key: "totalClearance" },
  { column: "blocks", key: "outfielderBlock" },
  { column: "recoveries", key: "ballRecovery" },
  { column: "dribbled_past", key: "challengeLost" },
  { column: "errors_to_shot", key: "errorLeadToAShot" },
  // passing & creation
  { column: "passes", key: "totalPass" },
  { column: "passes_accurate", key: "accuratePass" },
  { column: "key_passes", key: "keyPass" },
  { column: "long_balls", key: "totalLongBalls" },
  { column: "long_balls_accurate", key: "accurateLongBalls" },
  { column: "crosses", key: "totalCross" },
  { column: "crosses_accurate", key: "accurateCross" },
  { column: "xa", key: "expectedAssists", type: "REAL" },
  // attacking
  { column: "shots", key: "totalShots" },
  { column: "shots_on_target", key: "onTargetScoringAttempt" },
  { column: "xg", key: "expectedGoals", type: "REAL" },
  { column: "dribbles", key: "totalContest" },
  { column: "dribbles_won", key: "wonContest" },
  { column: "touches", key: "touches" },
  { column: "possession_lost", key: "possessionLostCtrl" },
  // goalkeeping
  { column: "saves", key: "saves" },
  { column: "saves_inside_box", key: "savedShotsFromInsideTheBox" },
  { column: "goals_prevented", key: "goalsPrevented", type: "REAL", optional: true },
  { column: "high_claims", key: "goodHighClaim" },
  { column: "punches", key: "punches" },
].map((f) => ({ type: "INTEGER", optional: false, ...f }));

// SofaScore includes `touches` only when it has detailed coverage of the match.
const COVERAGE_KEY = "touches";

module.exports = { DETAIL_STATS, COVERAGE_KEY };
