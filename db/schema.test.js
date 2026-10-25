import { getDb, initSchema, migrate } from "./index.js";

function freshDb() {
  return initSchema(getDb(":memory:"));
}

describe("schema", () => {
  it("creates all expected tables", () => {
    const db = freshDb();
    const names = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all()
      .map((r) => r.name);
    for (const t of [
      "leagues",
      "clubs",
      "players",
      "overrides",
      "seasons",
      "matches",
      "player_match_stats",
      "player_scores",
    ]) {
      expect(names).toContain(t);
    }
    db.close();
  });

  it("enforces foreign keys (stats need a real player)", () => {
    const db = freshDb();
    db.prepare("INSERT INTO seasons (id, label, start_year) VALUES ('s','s',2025)").run();
    // match with no clubs is fine; player_match_stats referencing a missing player is not.
    db.prepare("INSERT INTO matches (id) VALUES (1)").run();
    expect(() =>
      db.prepare("INSERT INTO player_match_stats (player_id, match_id) VALUES (999, 1)").run(),
    ).toThrow();
    db.close();
  });

  it("rejects an invalid eligibility_status via CHECK", () => {
    const db = freshDb();
    expect(() =>
      db.prepare("INSERT INTO players (name, eligibility_status) VALUES ('X','bogus')").run(),
    ).toThrow();
    // a valid one succeeds
    expect(() =>
      db.prepare("INSERT INTO players (name, eligibility_status) VALUES ('Y','review')").run(),
    ).not.toThrow();
    db.close();
  });

  it("requires an external id on overrides via CHECK", () => {
    const db = freshDb();
    expect(() =>
      db.prepare("INSERT INTO overrides (player_name, action) VALUES ('X','include')").run(),
    ).toThrow();
    expect(() =>
      db
        .prepare(
          "INSERT INTO overrides (player_name, action, transfermarkt_id) VALUES ('X','include','123')",
        )
        .run(),
    ).not.toThrow();
    db.close();
  });

  it("rejects out-of-range ratings via CHECK", () => {
    const db = freshDb();
    db.prepare("INSERT INTO players (id, name) VALUES (1,'P')").run();
    db.prepare("INSERT INTO matches (id) VALUES (1)").run();
    expect(() =>
      db
        .prepare("INSERT INTO player_match_stats (player_id, match_id, rating) VALUES (1,1,11)")
        .run(),
    ).toThrow();
    db.close();
  });
});

describe("migrations", () => {
  it("adds post-v1 columns to an existing v1 table, idempotently", () => {
    const db = getDb(":memory:");
    // A v1-era table, before detailed stats existed.
    db.exec(`CREATE TABLE player_match_stats (
      id INTEGER PRIMARY KEY, player_id INTEGER NOT NULL, match_id INTEGER NOT NULL,
      rating REAL, minutes INTEGER, goals INTEGER DEFAULT 0, assists INTEGER DEFAULT 0)`);
    db.prepare("INSERT INTO player_match_stats (player_id, match_id) VALUES (1, 1)").run();
    initSchema(db);
    initSchema(db); // second run must not try to re-add columns
    const cols = db.pragma("table_info(player_match_stats)").map((c) => c.name);
    expect(cols).toEqual(expect.arrayContaining(["has_detail", "duels_won", "xg", "saves"]));
    expect(db.pragma("table_info(players)").map((c) => c.name)).toContain("stats_checked_at");
    // existing rows survive, with the new columns NULL (= not collected yet)
    expect(db.prepare("SELECT has_detail, duels_won FROM player_match_stats").get()).toEqual({
      has_detail: null,
      duels_won: null,
    });
    db.close();
  });

  it("refuses a column name or type that isn't a plain identifier (no SQL injection)", () => {
    const db = initSchema(getDb(":memory:"));
    const bad = [
      { table: "players", column: "x; DROP TABLE players", type: "TEXT" },
      { table: "players", column: "ok_name", type: "TEXT DEFAULT (1)" },
      { table: "players p", column: "ok_name", type: "TEXT" },
    ];
    for (const col of bad) expect(() => migrate(db, [col])).toThrow(/unsafe migration/i);
    expect(db.pragma("table_info(players)").map((c) => c.name)).not.toContain("ok_name");
    db.close();
  });
});
