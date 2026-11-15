import { readFileSync } from "fs";
import { join } from "path";
import { getDb, initSchema } from "../../db/index.js";
import { seed } from "../../db/seed.js";
import {
  COMPETITION_CODES,
  parseLeagueClubs,
  parseLeagueClubLinks,
  applyClubLeagues,
  buildClubLeagueMap,
  normalizeClub,
} from "./competitions.js";

const fx = (name) =>
  readFileSync(join(process.cwd(), "scrapers", "transfermarkt", "__fixtures__", name), "utf8");

describe("parseLeagueClubs", () => {
  const clubs = parseLeagueClubs(fx("competition-esp2.html"));
  it("extracts the Segunda club list", () => {
    expect(clubs.length).toBeGreaterThan(18);
    expect(clubs).toContain("Racing Santander"); // the case we care about
  });
});

describe("parseLeagueClubLinks", () => {
  it("extracts each Botola club once, with its TM id", () => {
    const clubs = parseLeagueClubLinks(fx("competition-mar1.html"));
    expect(clubs).toHaveLength(16);
    expect(new Set(clubs.map((c) => c.tmId)).size).toBe(16);
    expect(clubs.every((c) => /^\d+$/.test(c.tmId))).toBe(true);
    // The TM spelling our players carry (SofaScore says "Fath Union Sport").
    expect(clubs).toContainEqual({ name: "FUS Rabat", tmId: "6371" });
  });

  it("maps the Botola, so its clubs get a league label", () => {
    expect(COMPETITION_CODES["mar-1"]).toBe("MAR1");
  });
});

describe("normalizeClub", () => {
  it("strips accents, case and punctuation", () => {
    expect(normalizeClub("Racing Santander")).toBe("racingsantander");
    expect(normalizeClub("Atlético de Madrid")).toBe("atleticodemadrid");
  });
});

describe("applyClubLeagues", () => {
  it("sets clubs.league_id by (normalized) name match", () => {
    const db = initSchema(getDb(":memory:"));
    seed(db);
    db.prepare("INSERT INTO clubs (id, name) VALUES (1, 'Racing Santander')").run();
    db.prepare("INSERT INTO clubs (id, name) VALUES (2, 'Atletico de Madrid')").run();
    db.prepare("INSERT INTO clubs (id, name) VALUES (3, 'Unknown FC')").run();

    const map = new Map([
      ["Racing Santander", "esp-2"],
      ["Atlético de Madrid", "esp-1"], // accented; should still match club #2
    ]);
    const updated = applyClubLeagues(db, map);

    expect(updated).toBe(2);
    expect(db.prepare("SELECT league_id FROM clubs WHERE id=1").get().league_id).toBe("esp-2");
    expect(db.prepare("SELECT league_id FROM clubs WHERE id=2").get().league_id).toBe("esp-1");
    expect(db.prepare("SELECT league_id FROM clubs WHERE id=3").get().league_id).toBeNull();
    db.close();
  });
});

describe("buildClubLeagueMap", () => {
  it("fetches every competition with an injected fetch", async () => {
    // A minimal page per code (parsing real pages is covered above; 16 full fixtures
    // made this test slow enough to time out on a busy machine).
    const urls = [];
    const map = await buildClubLeagueMap({
      fetchImpl: async (url) => {
        urls.push(url);
        const code = url.match(/wettbewerb\/(\w+)\//)[1];
        return `<table class="items"><tr><td><a href="/c/startseite/verein/1">Club ${code}</a></td></tr></table>`;
      },
      delay: 0,
    });
    expect(urls).toHaveLength(Object.keys(COMPETITION_CODES).length);
    expect(map.get("Club MAR1")).toBe("mar-1");
    expect(map.get("Club ES2")).toBe("esp-2");
  });
});
