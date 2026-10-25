import { readFileSync } from "fs";
import { join } from "path";
import { parseSearchPlayers, parseEvents, parseMatchStats, filterSeason } from "./parse.js";
import { pickBestMatch, norm } from "./match.js";

const fx = (name) =>
  JSON.parse(
    readFileSync(join(process.cwd(), "scrapers", "sofascore", "__fixtures__", name), "utf8"),
  );

describe("parseSearchPlayers", () => {
  it("extracts player id/name/team", () => {
    const players = parseSearchPlayers(fx("search-ziyech.json"));
    const z = players.find((p) => p.id === 249437);
    expect(z).toBeTruthy();
    expect(z.name).toMatch(/Ziyech/);
    expect(z.team).toBeTruthy();
  });

  it("returns [] on empty/garbage", () => {
    expect(parseSearchPlayers(null)).toEqual([]);
    expect(parseSearchPlayers({ results: [] })).toEqual([]);
  });
});

describe("parseEvents", () => {
  const events = parseEvents(fx("events-ziyech.json"));
  it("parses events with date, teams, tournament, season", () => {
    expect(events.length).toBeGreaterThan(0);
    const e = events[0];
    expect(e.id).toBeTruthy();
    expect(e.date).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(e.tournamentName).toBeTruthy();
    expect(e.uniqueTournamentId).toBeTruthy();
    expect(e.seasonYear).toBeTruthy();
  });

  it("takes each event's minutes from statisticsMap", () => {
    expect(events.find((e) => e.id === 12764250).minutes).toBe(9);
    expect(parseEvents({ events: [{ id: 1 }] })[0].minutes).toBeNull(); // no map: unknown
  });

  it("flags an unused sub only when onBenchMap says so", () => {
    const evs = parseEvents({
      events: [{ id: 1 }, { id: 2 }, { id: 3 }],
      statisticsMap: { 1: {}, 2: {}, 3: { minutesPlayed: 20 } },
      onBenchMap: { 1: true, 3: true },
    });
    // 1: benched, no minutes -> skip. 2: empty entry but not benched -> fetch (coverage
    // varies). 3: came off the bench and played -> fetch.
    expect(evs.map((e) => e.unusedSub)).toEqual([true, false, false]);
  });

  it("filterSeason keeps only the requested season", () => {
    const year = events[0].seasonYear;
    const filtered = filterSeason(events, year);
    expect(filtered.length).toBeGreaterThan(0);
    expect(filtered.every((e) => e.seasonYear === year)).toBe(true);
  });
});

describe("parseMatchStats", () => {
  it("extracts rating, minutes, goals, assists", () => {
    const s = parseMatchStats(fx("matchstats-ziyech.json"));
    expect(s.rating).toBe(8.5);
    expect(s.minutes).toBe(90);
    expect(s.goals).toBe(1);
    expect(s.assists).toBe(0);
  });

  it("returns null when the player has no stat line", () => {
    expect(parseMatchStats({})).toBeNull();
    expect(parseMatchStats(null)).toBeNull();
  });

  it("extracts detailed stats, treating omitted counts as 0", () => {
    const { detail } = parseMatchStats(fx("matchstats-ziyech.json"));
    expect(detail.duels_won).toBe(6);
    expect(detail.duels_lost).toBe(8);
    expect(detail.tackles).toBe(2);
    expect(detail.tackles_won).toBe(1);
    expect(detail.key_passes).toBe(4);
    expect(detail.xg).toBe(0.83);
    expect(detail.interceptions).toBe(0); // key absent from this payload
    expect(detail.goals_prevented).toBeNull(); // optional: absent = unknown, not 0
  });

  it("extracts goalkeeper stats", () => {
    const { detail } = parseMatchStats(fx("matchstats-gk.json"));
    expect(detail.saves).toBe(3);
    expect(detail.saves_inside_box).toBe(3);
    expect(detail.high_claims).toBe(0);
    expect(detail.interceptions).toBe(2);
  });

  it("has no detail for a basic-coverage match (no zeros masquerading as data)", () => {
    const s = parseMatchStats(fx("matchstats-basic.json"));
    expect(s.minutes).toBe(90);
    expect(s.rating).toBeNull();
    expect(s.detail).toBeNull();
  });
});

describe("pickBestMatch", () => {
  const results = [
    { id: 1, name: "Hakim Ziyech", team: "Al Duhail SC" },
    { id: 249437, name: "Hakim Ziyech", team: "Wydad Casablanca" },
    { id: 3, name: "Hakim Other", team: "X" },
  ];

  it("prefers the exact name + matching club", () => {
    const m = pickBestMatch(results, { name: "Hakim Ziyech", clubName: "Wydad Casablanca" });
    expect(m.id).toBe(249437);
  });

  it("normalizes accents when comparing names", () => {
    const m = pickBestMatch([{ id: 9, name: "Sofyan Amrabat", team: "Fenerbahce" }], {
      name: "Sofyán Amrabât",
      clubName: "Fenerbahçe",
    });
    expect(m.id).toBe(9);
  });

  it("returns null when nothing matches confidently", () => {
    expect(pickBestMatch([], { name: "x" })).toBeNull();
    expect(
      pickBestMatch([{ id: 1, name: "Someone Else", team: "Y" }], {
        name: "Target Name",
        clubName: "Z",
      }),
    ).toBeNull();
  });

  it("norm strips accents and punctuation", () => {
    expect(norm("Fenerbahçe S.K.")).toBe("fenerbahce sk");
  });
});
