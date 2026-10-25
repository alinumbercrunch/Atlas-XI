import { getDb, initSchema } from "../../db/index.js";
import { seed, CURRENT_SEASON } from "../../db/seed.js";
import { upsertMatch, upsertPlayerMatchStat } from "./ingest.js";
import { resolveMatchLeagues } from "../../rating/run.js";
import { eventsToFetch, eligiblePlayers } from "./run.js";

const SEASON_START = CURRENT_SEASON.startTimestamp;
const DAY = 86400;

// A fake event-pages client: pages[n] is what /events/last/n returns. Counts requests.
function fakeClient(pages) {
  const client = {
    calls: 0,
    playerEvents: async (_id, page) => {
      client.calls += 1;
      return pages[page] ?? { events: [], hasNextPage: false };
    },
  };
  return client;
}

// One SofaScore event payload page. ev = [id, daysIntoSeason, minutes, seasonYear?]
function page(evs, hasNextPage) {
  return {
    hasNextPage,
    events: evs.map(([id, day, , year = CURRENT_SEASON.short]) => ({
      id,
      startTimestamp: SEASON_START + day * DAY,
      season: { year },
    })),
    statisticsMap: Object.fromEntries(
      evs.map(([id, , minutes]) => [id, minutes ? { minutesPlayed: minutes } : {}]),
    ),
    onBenchMap: Object.fromEntries(
      evs.filter(([, , minutes]) => !minutes).map(([id]) => [id, true]),
    ),
  };
}

const opts = (stored = [], trustStored = true) => ({
  isStored: (id) => stored.includes(id),
  trustStored,
  seasonYear: CURRENT_SEASON.short,
});

describe("eventsToFetch (low-profile page walk)", () => {
  it("skips unused-sub appearances without a stats request", async () => {
    const client = fakeClient([
      page(
        [
          [1, 10, 90],
          [2, 17, 0],
        ],
        false,
      ),
    ]);
    const todo = await eventsToFetch(client, 9, opts());
    expect(todo.map((e) => e.id)).toEqual([1]);
  });

  it("stops paging at already-stored matches once the player had a full pass", async () => {
    const client = fakeClient([
      page(
        [
          [3, 40, 90],
          [4, 47, 90],
        ],
        true,
      ),
      page([[1, 10, 90]], false),
    ]);
    const todo = await eventsToFetch(client, 9, opts([3]));
    expect(todo.map((e) => e.id)).toEqual([4]);
    expect(client.calls).toBe(1); // never requested the older page
  });

  it("keeps paging past stored matches when the last pass was incomplete", async () => {
    const client = fakeClient([page([[3, 40, 90]], true), page([[1, 10, 90]], false)]);
    const todo = await eventsToFetch(client, 9, opts([3], false));
    expect(todo.map((e) => e.id)).toEqual([1]);
    expect(client.calls).toBe(2);
  });

  it("stops at the season start and ignores other seasons' events", async () => {
    const client = fakeClient([
      page(
        [
          [5, -20, 90, "25/26"],
          [6, 5, 90],
        ],
        true,
      ),
      page([[7, -60, 90, "25/26"]], true),
    ]);
    const todo = await eventsToFetch(client, 9, opts());
    expect(todo.map((e) => e.id)).toEqual([6]);
    expect(client.calls).toBe(1);
  });
});

describe("eligiblePlayers (recheck window)", () => {
  function dbWith(players) {
    const db = initSchema(getDb(":memory:"));
    seed(db);
    const ins = db.prepare(
      `INSERT INTO players (id, name, sofascore_id, stats_checked_at, market_value, eligibility_status)
       VALUES (?, ?, ?, ?, ?, 'eligible')`,
    );
    for (const p of players) ins.run(...p);
    return db;
  }
  const now = Date.parse("2026-10-25T12:00:00Z");
  const hoursAgo = (h) => new Date(now - h * 3600e3).toISOString();

  // Give a player one league match on `date` (Premier League, tournament 17).
  function addLeagueMatch(db, playerId, date) {
    const matchId = upsertMatch(
      db,
      { id: 1000 + playerId, uniqueTournamentId: 17, home: "A", away: "B", date },
      { seasonId: CURRENT_SEASON.id },
    );
    resolveMatchLeagues(db);
    upsertPlayerMatchStat(db, { playerId, matchId, rating: 7, minutes: 90 });
  }

  it("skips recently checked players and orders the stalest first", () => {
    const db = dbWith([
      [1, "Fresh", 11, hoursAgo(2), 9e6],
      [2, "Active stale", 12, hoursAgo(30), 1e6],
      [3, "Never", 13, null, 5e5],
      [4, "Unmatched recent", null, hoursAgo(30), 8e6], // weekly for unmatched
      [5, "Unmatched old", null, hoursAgo(24 * 8), 7e6],
      [6, "Inactive 30h", 16, hoursAgo(30), 6e6], // no recent league match: every ~3 days
      [7, "Inactive 4d", 17, hoursAgo(96), 4e6],
    ]);
    addLeagueMatch(db, 2, "2026-10-20");
    addLeagueMatch(db, 6, "2026-08-01"); // too long ago to count as active
    const names = eligiblePlayers(db, { now }).map((p) => p.name);
    expect(names).toEqual(["Never", "Unmatched old", "Inactive 4d", "Active stale"]);
    expect(eligiblePlayers(db, { now, force: true })).toHaveLength(7);
    db.close();
  });
});
