import { getDb, initSchema } from "../db/index.js";
import { runEtl } from "./run.js";

// Stub stages that just record the order they run in; operate on the shared db.
function makeDeps(calls) {
  return {
    discover: async ({ db }) => {
      calls.push("discover");
      expect(db).toBeTruthy(); // shared db is threaded through
      return { eligible: 0 };
    },
    fetchStats: async ({ db }) => {
      calls.push("stats");
      expect(db).toBeTruthy();
      return { matched: 0 };
    },
    rating: {
      resolveMatchLeagues: () => calls.push("resolve"),
      resolveClubLeagues: () => calls.push("clubleagues"),
      computeAllScores: () => {
        calls.push("compute");
        return 0;
      },
      persistBestXI: () => {
        calls.push("persist");
        return 0;
      },
      buildBestXI: () => ({ filled: 0, xi: [] }),
    },
    images: {
      playersNeedingImages: () => [],
      downloadImages: async () => {
        calls.push("images");
        return { saved: 0, skipped: 0, missing: 0 };
      },
    },
    competitions: {
      buildClubLeagueMap: async () => {
        calls.push("clubmap");
        return new Map();
      },
      applyClubLeagues: () => 0,
    },
    history: {
      run: async () => {
        calls.push("history");
        return {};
      },
    },
    photos: {
      run: async () => {
        calls.push("photos");
        return {};
      },
    },
  };
}

describe("runEtl", () => {
  it("runs all stages in order on one db", async () => {
    const calls = [];
    const db = initSchema(getDb(":memory:"));
    const summary = await runEtl({ db, deps: makeDeps(calls) });
    expect(calls).toEqual([
      "discover",
      "stats",
      "history",
      "clubmap",
      "resolve",
      "clubleagues",
      "compute",
      "persist",
      "images",
    ]);
    expect(summary.stages.discover).toBeTruthy();
    expect(summary.bestXiFilled).toBe(0);
    db.close();
  });

  it("runs the opt-in photos stage only when asked", async () => {
    const calls = [];
    const db = initSchema(getDb(":memory:"));
    await runEtl({ db, stages: ["photos"], deps: makeDeps(calls) });
    expect(calls).toEqual(["photos"]);
    db.close();
  });

  it("respects the stages filter (rate only)", async () => {
    const calls = [];
    const db = initSchema(getDb(":memory:"));
    await runEtl({ db, stages: ["rate"], deps: makeDeps(calls) });
    expect(calls).toEqual(["resolve", "clubleagues", "compute", "persist"]);
    db.close();
  });

  it("can skip the rate stage", async () => {
    const calls = [];
    const db = initSchema(getDb(":memory:"));
    await runEtl({ db, stages: ["discover", "stats"], deps: makeDeps(calls) });
    expect(calls).toEqual(["discover", "stats"]);
    db.close();
  });
});

// The tests above stub every stage, so also check the real modules expose exactly
// what runEtl calls (a missing export only surfaced hours into a live run before).
describe("real stage modules", () => {
  it("export every function runEtl uses", async () => {
    const mod = (p) => import(p).then((m) => m.default ?? m);
    expect(typeof (await mod("../scrapers/transfermarkt/run.js")).run).toBe("function");
    expect(typeof (await mod("../scrapers/sofascore/run.js")).run).toBe("function");
    expect(typeof (await mod("../scrapers/sofascore/history.js")).run).toBe("function");
    const competitions = await mod("../scrapers/transfermarkt/competitions.js");
    expect(typeof competitions.buildClubLeagueMap).toBe("function");
    expect(typeof competitions.applyClubLeagues).toBe("function");
    const rating = await mod("../rating/run.js");
    for (const fn of [
      "resolveMatchLeagues",
      "resolveClubLeagues",
      "computeAllScores",
      "persistBestXI",
      "buildBestXI",
    ]) {
      expect(typeof rating[fn]).toBe("function");
    }
    const images = await mod("../scrapers/sofascore/images.js");
    expect(typeof images.downloadImages).toBe("function");
    expect(typeof images.playersNeedingImages).toBe("function");
    expect(typeof (await mod("../scrapers/wikimedia/photos.js")).run).toBe("function");
  }, 30000); // loads Playwright and every stage: slow on a busy machine, not a hang
});
