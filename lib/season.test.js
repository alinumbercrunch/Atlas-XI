import { currentSeason, seasonFromStartYear } from "./season.js";

describe("currentSeason", () => {
  it("rolls over on July 1", () => {
    expect(currentSeason({ date: new Date(2026, 5, 30), override: "" }).id).toBe("2025-2026");
    expect(currentSeason({ date: new Date(2026, 6, 1), override: "" }).id).toBe("2026-2027");
    expect(currentSeason({ date: new Date(2026, 9, 25), override: "" }).short).toBe("26/27");
  });

  it("accepts a start-year or short-form override", () => {
    const date = new Date(2026, 9, 25);
    expect(currentSeason({ date, override: "2025" }).id).toBe("2025-2026");
    expect(currentSeason({ date, override: "25/26" }).id).toBe("2025-2026");
  });

  it("rejects a malformed override loudly", () => {
    expect(() => currentSeason({ override: "last season" })).toThrow(/Invalid SEASON/);
    expect(() => currentSeason({ override: "25/27" })).toThrow(/Invalid SEASON/); // not consecutive
    expect(() => currentSeason({ override: "202" })).toThrow(/Invalid SEASON/);
  });

  it("formats every form consistently, including the century turn", () => {
    expect(seasonFromStartYear(2099)).toEqual({
      id: "2099-2100",
      label: "2099/00",
      short: "99/00",
      startYear: 2099,
      startTimestamp: Date.UTC(2099, 6, 1) / 1000,
    });
  });
});
