import { getDb, initSchema } from "../../../db/index.js";
import { seed, CURRENT_SEASON } from "../../../db/seed.js";
import { upsertMatch, upsertPlayerMatchStat } from "../../../scrapers/sofascore/ingest.js";
import { resolveMatchLeagues, computeAllScores, persistBestXI } from "../../../rating/run.js";
import {
  getLeagues,
  getSummary,
  getBrowsePlayers,
  getBestXI,
  getPlayer,
  getScoredPlayerIds,
  getPlayerSeasons,
  getCurrentSeason,
  getPhotoCredits,
} from "./queries.js";

// Build a small realistic DB: two eligible players with Premier League stats.
function seededDb() {
  const db = initSchema(getDb(":memory:"));
  seed(db);
  const add = (id, name, pos) =>
    db
      .prepare(
        "INSERT INTO players (id, name, primary_position, eligibility_status) VALUES (?,?,?, 'eligible')",
      )
      .run(id, name, pos);
  add(1, "Striker One", "ST");
  add(2, "Keeper Two", "GK");
  const m1 = upsertMatch(
    db,
    { id: 1, uniqueTournamentId: 17, home: "A", away: "B" },
    { seasonId: CURRENT_SEASON.id },
  );
  const m2 = upsertMatch(
    db,
    { id: 2, uniqueTournamentId: 17, home: "A", away: "C" },
    { seasonId: CURRENT_SEASON.id },
  );
  resolveMatchLeagues(db);
  upsertPlayerMatchStat(db, {
    playerId: 1,
    matchId: m1,
    rating: 8,
    minutes: 900,
    goals: 6,
    detail: { shots: 30, shots_on_target: 12, xg: 5, key_passes: 10 },
  });
  upsertPlayerMatchStat(db, { playerId: 2, matchId: m2, rating: 7, minutes: 900 });
  computeAllScores(db);
  persistBestXI(db, { minMinutes: 450 });
  return db;
}

describe("query layer", () => {
  it("getLeagues returns all 16, strongest first", () => {
    const db = seededDb();
    const leagues = getLeagues(db);
    expect(leagues).toHaveLength(16);
    expect(leagues[0].id).toBe("eng-1");
    db.close();
  });

  it("getSummary counts eligible players and scored/league matches", () => {
    const db = seededDb();
    const s = getSummary(db);
    expect(s.eligible).toBe(2);
    expect(s.scored).toBe(2);
    expect(s.matches).toBe(2);
    db.close();
  });

  it("getBrowsePlayers ranks by score and derives the player's league", () => {
    const db = seededDb();
    const players = getBrowsePlayers(db);
    expect(players).toHaveLength(2);
    expect(players[0].name).toBe("Striker One"); // higher rating => higher score
    expect(players[0].leagueId).toBe("eng-1");
    db.close();
  });

  it("getBestXI reads the persisted XI and places players in their slots", () => {
    const db = seededDb();
    const { xi, filled } = getBestXI(db);
    expect(filled).toBe(2);
    expect(xi.find((s) => s.slot === "GK").player.name).toBe("Keeper Two");
    expect(xi.find((s) => s.slot === "ST").player.name).toBe("Striker One");
    db.close();
  });

  it("getScoredPlayerIds lists rated players for static pages", () => {
    const db = seededDb();
    expect(getScoredPlayerIds(db).sort()).toEqual([1, 2]);
    db.close();
  });

  it("getPlayer returns score components + a match log", () => {
    const db = seededDb();
    const p = getPlayer(db, 1);
    expect(p.name).toBe("Striker One");
    expect(p.leagueId).toBe("eng-1");
    expect(p.wavg).toBeCloseTo(8, 5);
    expect(p.coefficient).toBeCloseTo(1, 5); // Premier League
    expect(p.matchLog.length).toBe(1);
    expect(p.matchLog[0].league).toBe("Premier League");
    db.close();
  });

  it("exposes free photos and credits them only for players the site shows", () => {
    const db = seededDb();
    const add = db.prepare(
      `INSERT INTO player_photos (player_id, file, title, page_url, artist, license, license_url, checked_at)
       VALUES (?, ?, 'File:X.jpg', 'https://commons.wikimedia.org/wiki/File:X.jpg', 'Ann', 'CC0', NULL, 'now')`,
    );
    add.run(1, "1.jpg");
    db.prepare(
      "INSERT INTO players (id, name, eligibility_status) VALUES (9, 'Unrated', 'eligible')",
    ).run();
    add.run(9, "9.jpg"); // has a photo but no score -> no page -> no credit
    expect(getBrowsePlayers(db).find((p) => p.id === 1).photoFile).toBe("1.jpg");
    expect(getBestXI(db).xi.find((s) => s.slot === "ST").player.photoFile).toBe("1.jpg");
    expect(getPlayer(db, 1)).toMatchObject({
      photoFile: "1.jpg",
      photoArtist: "Ann",
      photoLicense: "CC0",
    });
    expect(getPlayer(db, 2).photoFile).toBeNull();
    expect(getPhotoCredits(db).map((c) => c.name)).toEqual(["Striker One"]);
    db.close();
  });

  it("getCurrentSeason reads the seeded current season", () => {
    const db = seededDb();
    expect(getCurrentSeason(db)).toEqual({ id: CURRENT_SEASON.id, label: CURRENT_SEASON.label });
    expect(getCurrentSeason(null)).toBeNull();
    db.close();
  });

  it("getPlayer computes position stats from detailed rows only", () => {
    const db = seededDb();
    const st = getPlayer(db, 1);
    expect(st.statMinutes).toBe(900);
    const val = (id) => st.stats.find((s) => s.id === id).value;
    expect(st.stats.map((s) => s.id)[0]).toBe("goals90"); // ST's key stat first
    expect(val("goals90")).toBeCloseTo(0.6, 6); // 6 / 900 * 90
    expect(val("shots_on_target_pct")).toBeCloseTo(0.4, 6); // 12 / 30
    // Each match carries its own stats for per-match made/total; no detail => null.
    expect(st.matchLog[0].stats).toMatchObject({ shots: 30, shots_on_target: 12 });
    expect(getPlayer(db, 2).matchLog[0].stats).toBeNull();
    // The keeper's row was stored without detailed stats: no numbers, not zeros.
    const gk = getPlayer(db, 2);
    expect(gk.statMinutes).toBe(0);
    expect(gk.stats.every((s) => s.value == null)).toBe(true);
    db.close();
  });

  it("getBrowsePlayers carries each player's summed detailed stats", () => {
    const db = seededDb();
    const [st] = getBrowsePlayers(db);
    expect(st.stats).toMatchObject({ minutes: 900, sums: { shots: 30, xg: 5 } });
    db.close();
  });

  it("getPlayer's match log and stats cover the current season only", () => {
    const db = seededDb();
    db.prepare(
      "INSERT INTO seasons (id, label, start_year) VALUES ('1999-2000', '1999/00', 1999)",
    ).run();
    const old = upsertMatch(
      db,
      { id: 99, uniqueTournamentId: 17, home: "A", away: "D" },
      { seasonId: "1999-2000" },
    );
    resolveMatchLeagues(db);
    upsertPlayerMatchStat(db, {
      playerId: 1,
      matchId: old,
      rating: 6,
      minutes: 90,
      detail: { shots: 9 },
    });
    const p = getPlayer(db, 1);
    expect(p.matchLog).toHaveLength(1);
    expect(p.statMinutes).toBe(900);
    db.close();
  });

  it("getPlayerSeasons aggregates per season and orders chronologically", () => {
    const db = seededDb();
    const ins = db.prepare(
      "INSERT INTO player_season_stats (player_id, season_year, league_id, rating, minutes, appearances, goals, assists) VALUES (?,?,?,?,?,?,?,?)",
    );
    ins.run(1, "25/26", "eng-1", 7.5, 2000, 25, 10, 5);
    ins.run(1, "24/25", "eng-1", 7.0, 2000, 25, 8, 4);
    const seasons = getPlayerSeasons(db, 1);
    expect(seasons.map((s) => s.year)).toEqual(["24/25", "25/26"]); // chronological
    // improving player: later season scores higher
    expect(seasons[1].score).toBeGreaterThan(seasons[0].score);
    expect(seasons[1].score).toBeCloseTo(((7.5 * 2000 + 6.2 * 500) / 2500) * 1.0, 3);
    db.close();
  });

  it("getBrowsePlayers applies the minutes floor", () => {
    const db = seededDb();
    db.prepare(
      "INSERT INTO players (id, name, primary_position, eligibility_status) VALUES (3, 'Cameo Kid', 'ST', 'eligible')",
    ).run();
    db.prepare(
      "INSERT INTO player_scores (player_id, season_id, matches_count, minutes, score) VALUES (3, ?, 2, 100, 6.5)",
    ).run(CURRENT_SEASON.id);
    expect(getBrowsePlayers(db).map((p) => p.name)).not.toContain("Cameo Kid");
    db.close();
  });

  it("guards a missing db", () => {
    expect(getLeagues(null)).toEqual([]);
    expect(getBestXI(null).filled).toBe(0);
    expect(getSummary(null).eligible).toBe(0);
    expect(getPlayer(null, 1)).toBeNull();
    expect(getScoredPlayerIds(null)).toEqual([]);
  });
});
