import {
  STAT_DEFS,
  POSITION_STATS,
  STAT_COLUMNS,
  MIN_STAT_MINUTES,
  statValue,
  positionStats,
  formatStat,
  ratioCounts,
  ratioStats,
  formatCounts,
} from "./stats.js";
import { POSITIONS } from "./queries.js";

const sums = {
  duels_won: 60,
  duels_lost: 40,
  interceptions: 18,
  tackles: 3,
  tackles_won: 2,
  errors_to_shot: 1,
};

describe("statValue", () => {
  it("computes per-90, success-rate and total stats", () => {
    expect(statValue("interceptions90", sums, 900)).toBeCloseTo(1.8, 6); // 18 / 900 * 90
    expect(statValue("duels_pct", sums, 900)).toBeCloseTo(0.6, 6); // 60 / (60 + 40)
    expect(statValue("errors", sums, 900)).toBe(1);
  });

  it("returns null for a thin sample", () => {
    expect(statValue("interceptions90", sums, MIN_STAT_MINUTES - 1)).toBeNull();
    expect(statValue("tackles_pct", sums, 900)).toBeNull(); // only 3 attempts
    expect(statValue("duels_pct", null, 900)).toBeNull();
    expect(statValue("nope", sums, 900)).toBeNull();
  });

  it("is null (not 0) when an optional stat was never reported", () => {
    expect(statValue("goals_prevented", { goals_prevented: null }, 900)).toBeNull();
  });
});

describe("position stat selections", () => {
  it("cover every position, with only defined stats", () => {
    expect(Object.keys(POSITION_STATS).sort()).toEqual([...POSITIONS].sort());
    for (const ids of Object.values(POSITION_STATS)) {
      for (const id of ids) expect(STAT_DEFS[id]).toBeDefined();
    }
  });

  it("positionStats returns the position's stats in order, flagged lower-is-better", () => {
    const cb = positionStats("CB", sums, 900);
    expect(cb.map((s) => s.id)).toEqual(POSITION_STATS.CB);
    expect(cb.find((s) => s.id === "errors")).toMatchObject({ value: 1, lower: true });
    expect(positionStats(null, sums, 900)).toEqual([]);
  });

  it("STAT_COLUMNS lists each column once", () => {
    expect(new Set(STAT_COLUMNS).size).toBe(STAT_COLUMNS.length);
    expect(STAT_COLUMNS).toEqual(expect.arrayContaining(["duels_won", "duels_lost", "xg"]));
  });
});

describe("formatStat", () => {
  it("formats by kind", () => {
    expect(formatStat("duels_pct", 0.4286)).toBe("43%");
    expect(formatStat("interceptions90", 1.8)).toBe("1.80");
    expect(formatStat("touches90", 64.2)).toBe("64");
    expect(formatStat("errors", 2)).toBe("2");
    expect(formatStat("goals_prevented", 1.37)).toBe("1.4");
    expect(formatStat("duels_pct", null)).toBe("—");
  });
});

describe("made/total counts", () => {
  it("ratioCounts gives successful / attempted for success-rate stats only", () => {
    expect(ratioCounts("dribbles_pct", { dribbles_won: 3, dribbles: 5 })).toEqual({
      made: 3,
      total: 5,
    });
    expect(ratioCounts("duels_pct", sums)).toEqual({ made: 60, total: 100 }); // won + lost
    expect(ratioCounts("interceptions90", sums)).toBeNull(); // not a rate
    expect(ratioCounts("dribbles_pct", null)).toBeNull(); // no detailed stats
  });

  it("ratioStats picks the position's success-rate stats, in order", () => {
    expect(ratioStats("W")).toEqual(["dribbles_pct", "crosses_pct"]);
    expect(ratioStats(null)).toEqual([]);
  });

  it("formatCounts", () => {
    expect(formatCounts({ made: 3, total: 5 })).toBe("3/5");
    expect(formatCounts(null)).toBe("—");
  });

  it("positionStats carries season counts for rates", () => {
    const duels = positionStats("CB", sums, 900).find((s) => s.id === "duels_pct");
    expect(duels.counts).toEqual({ made: 60, total: 100 });
  });
});
