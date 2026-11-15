import { readFileSync } from "fs";
import { join } from "path";
import { getDb, initSchema } from "../../db/index.js";
import { seed } from "../../db/seed.js";
import { createRequire } from "node:module";
import { run, planEnrichment, applyListUpdates } from "./run.js";

// The CommonJS instance run.js itself requires (an ESM import would be a second copy,
// with a different error class identity).
const require = createRequire(import.meta.url);
const { TransfermarktClient, TransfermarktStopError } = require("./client.js");
const { parseProfile } = require("./parse.js");

const now = Date.parse("2026-10-25T12:00:00Z");
const daysAgo = (d) => new Date(now - d * 86400e3).toISOString();
const stub = (tmId, extra = {}) => ({ tmId, name: `P${tmId}`, slug: `p-${tmId}`, ...extra });
const fx = (name) =>
  readFileSync(join(process.cwd(), "scrapers", "transfermarkt", "__fixtures__", name), "utf8");
// A Transfermarkt client whose lists and squads are all empty, unless overridden.
const tmClient = (overrides = {}) => ({
  listMostValuable: async () => "<html></html>",
  competitionPage: async () => fx("competition-mar1.html"),
  squadPage: async () => "<html></html>",
  ...overrides,
});

describe("planEnrichment", () => {
  it("fetches new players and stale profiles; list-updates the rest", () => {
    const known = new Map([
      ["2", daysAgo(3)], // fresh
      ["3", daysAgo(20)], // stale
      ["4", daysAgo(40)], // stalest
    ]);
    const { profiles, listOnly } = planEnrichment(
      [stub("1"), stub("2"), stub("3"), stub("4")],
      known,
      { now },
    );
    expect(profiles.map((s) => s.tmId)).toEqual(["1", "4", "3"]); // new first, then stalest
    expect(listOnly.map((s) => s.tmId)).toEqual(["2"]);
  });

  it("caps stale refreshes (never new players); leftovers get a list update", () => {
    const known = new Map([
      ["2", daysAgo(20)],
      ["3", daysAgo(30)],
    ]);
    const { profiles, listOnly } = planEnrichment([stub("1"), stub("2"), stub("3")], known, {
      now,
      maxRefresh: 1,
    });
    expect(profiles.map((s) => s.tmId)).toEqual(["1", "3"]);
    expect(listOnly.map((s) => s.tmId)).toEqual(["2"]);
  });

  it("force refreshes everything", () => {
    const known = new Map([["2", daysAgo(1)]]);
    const { profiles } = planEnrichment([stub("2")], known, { now, force: true });
    expect(profiles.map((s) => s.tmId)).toEqual(["2"]);
  });
});

describe("applyListUpdates", () => {
  it("moves club + market value from the list, keeping values the list lacks", () => {
    const db = initSchema(getDb(":memory:"));
    db.prepare("INSERT INTO clubs (id, name) VALUES (1, 'Old FC')").run();
    db.prepare(
      "INSERT INTO players (name, transfermarkt_id, club_id, market_value) VALUES ('A', '7', 1, 500)",
    ).run();
    applyListUpdates(db, [stub("7", { clubName: "New FC", marketValue: 900 })]);
    const row = () =>
      db
        .prepare(
          "SELECT c.name club, p.market_value mv FROM players p JOIN clubs c ON c.id = p.club_id",
        )
        .get();
    expect(row()).toEqual({ club: "New FC", mv: 900 });
    applyListUpdates(db, [stub("7", { clubName: null, marketValue: null })]);
    expect(row()).toEqual({ club: "New FC", mv: 900 }); // nothing wiped
    db.close();
  });
});

describe("run (weekly gate + refusal)", () => {
  const freshDb = () => {
    const db = initSchema(getDb(":memory:"));
    seed(db);
    return db;
  };

  it("skips discovery when it ran within the week", async () => {
    const db = freshDb();
    db.prepare("INSERT INTO schema_meta (key, value) VALUES ('tm_discovered_at', ?)").run(
      daysAgo(2),
    );
    const client = { listMostValuable: vi.fn() };
    expect(await run({ db, client, now })).toEqual({ skipped: true });
    expect(client.listMostValuable).not.toHaveBeenCalled();
    db.close();
  });

  it("keeps discovery due when a position's list failed", async () => {
    const db = freshDb();
    const client = tmClient({
      listMostValuable: async (_land, _page, { positionId }) => {
        if (positionId === 3) throw new Error("502 Bad Gateway");
        return "<html></html>"; // empty lists: nothing to enrich
      },
    });
    const counts = await run({ db, client, now });
    expect(counts.incomplete).toEqual([3]);
    expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'tm_discovered_at'").get()).toBe(
      undefined,
    );
    db.close();
  });

  it("records a completed discovery", async () => {
    const db = freshDb();
    await run({ db, client: tmClient(), now });
    expect(
      db.prepare("SELECT value FROM schema_meta WHERE key = 'tm_discovered_at'").get(),
    ).toEqual({ value: new Date(now).toISOString() });
    db.close();
  });

  it("stops on a refusal and leaves discovery due for next time", async () => {
    const db = freshDb();
    const client = tmClient({
      listMostValuable: async () => {
        throw new TransfermarktStopError("Transfermarkt refused us (403)");
      },
    });
    const counts = await run({ db, client, now });
    expect(counts.stopped).toBe("blocked");
    expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'tm_discovered_at'").get()).toBe(
      undefined,
    );
    db.close();
  });
});

describe("run (Botola squads)", () => {
  it("adds squad players without a market value, at the squad's own club", async () => {
    const db = initSchema(getDb(":memory:"));
    seed(db);
    const profile = parseProfile(fx("profile-eligible.html"));
    const client = tmClient({
      squadPage: async (clubId) => (clubId === "4697" ? fx("squad-kacm.html") : "<html></html>"),
      fetchProfile: async (slug, tmId) => ({ ...profile, tmId, slug }),
    });
    const counts = await run({ db, client, now });
    expect(counts.incomplete).toBeUndefined();
    expect(counts.eligible).toBeGreaterThan(20);
    expect(
      db
        .prepare(
          `SELECT c.name club FROM players p JOIN clubs c ON c.id = p.club_id
           WHERE p.transfermarkt_id = '1410532'`, // Anass Rachak: no market value
        )
        .get(),
    ).toEqual({ club: "KACM Marrakech" });
    db.close();
  });
});

describe("run (Botola squad outage)", () => {
  it("keeps discovery due when a squad page failed", async () => {
    const db = initSchema(getDb(":memory:"));
    seed(db);
    const client = tmClient({
      squadPage: async (clubId) => {
        if (clubId === "6371") throw new Error("502 Bad Gateway"); // FUS Rabat
        return "<html></html>";
      },
    });
    const counts = await run({ db, client, now });
    expect(counts.incomplete).toEqual(["FUS Rabat"]);
    expect(db.prepare("SELECT value FROM schema_meta WHERE key = 'tm_discovered_at'").get()).toBe(
      undefined,
    );
    db.close();
  });
});

describe("TransfermarktClient refusals", () => {
  it("turns a persistent 403 into TransfermarktStopError", async () => {
    const refused = Object.assign(new Error("Request failed (403)"), { status: 403 });
    let calls = 0;
    const c = new TransfermarktClient({
      delay: 0,
      backoff: 0,
      refusalBackoff: 0,
      fetchImpl: async () => {
        calls += 1;
        throw refused;
      },
    });
    await expect(c.search("x")).rejects.toBeInstanceOf(TransfermarktStopError);
    expect(calls).toBe(3);
  });
});
