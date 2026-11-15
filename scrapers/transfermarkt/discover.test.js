import { readFileSync } from "fs";
import { join } from "path";
import {
  parseList,
  parseLastPage,
  discoverByNation,
  discoverBySquads,
  TM_POSITION_IDS,
} from "./discover.js";

const fx = (name) =>
  readFileSync(join(process.cwd(), "scrapers", "transfermarkt", "__fixtures__", name), "utf8");

describe("parseList", () => {
  const stubs = parseList(fx("list-morocco.html"));

  it("parses 25 player stubs from a page", () => {
    expect(stubs).toHaveLength(25);
  });

  it("extracts name, tmId, position, club, citizenships, market value", () => {
    const hakimi = stubs[0];
    expect(hakimi.name).toBe("Achraf Hakimi");
    expect(hakimi.tmId).toMatch(/^\d+$/);
    expect(hakimi.position).toBe("FB");
    expect(hakimi.citizenships.map((c) => c.toLowerCase())).toContain("morocco");
    expect(hakimi.clubName).toBeTruthy();
    expect(hakimi.marketValue).toBeGreaterThan(0);
  });

  it("captures dual-nationals (most of page 1)", () => {
    const dual = stubs.filter((s) => s.citizenships.length > 1);
    expect(dual.length).toBeGreaterThan(10);
  });
});

describe("parseLastPage", () => {
  it("reads the highest page number from pagination", () => {
    expect(parseLastPage(fx("list-morocco.html"))).toBe(20);
  });
});

describe("discoverByNation", () => {
  it("walks every position's list, paginates, and de-duplicates", async () => {
    // Fake client recording (position, page): the real list page for CBs and DMs (the same
    // 25 players twice), empty lists elsewhere — parsing the big fixture is the slow part.
    const list = fx("list-morocco.html");
    const calls = [];
    const client = {
      listMostValuable: async (_land, page, { positionId }) => {
        calls.push([positionId, page]);
        return positionId === 3 || positionId === 6 ? list : "<html></html>";
      },
    };
    const { stubs, failedPositions } = await discoverByNation(client, { maxPages: 2 });
    expect(failedPositions).toEqual([]);
    // Same 25 players on every page => dedupe by tmId collapses to 25 unique players.
    expect(stubs).toHaveLength(25);
    expect(new Set(calls.map(([pos]) => pos))).toEqual(new Set(TM_POSITION_IDS));
    expect(calls.filter(([pos]) => pos === 3).map(([, page]) => page)).toEqual([1, 2]);
  });

  it("stops a position's list at its last page or an empty page", async () => {
    const calls = [];
    const client = {
      listMostValuable: async (_land, page, { positionId }) => {
        calls.push([positionId, page]);
        return positionId === 1 ? fx("list-morocco.html") : "<html></html>"; // empty list
      },
    };
    await discoverByNation(client, { maxPages: 3 });
    expect(calls.filter(([pos]) => pos === 2)).toEqual([[2, 1]]); // empty: one request
    expect(calls.filter(([pos]) => pos === 1)).toHaveLength(3); // fixture claims 20 pages
  });

  it("survives one position's outage and reports it; a refusal still propagates", async () => {
    const flaky = {
      listMostValuable: async (_land, _page, { positionId }) => {
        if (positionId === 3) throw new Error("502 Bad Gateway");
        return fx("list-morocco.html");
      },
    };
    const { stubs, failedPositions } = await discoverByNation(flaky, { maxPages: 1 });
    expect(stubs).toHaveLength(25); // the other positions still count
    expect(failedPositions).toEqual([3]);

    const refusing = {
      listMostValuable: async () => {
        throw Object.assign(new Error("refused"), { name: "TransfermarktStopError" });
      },
    };
    await expect(discoverByNation(refusing)).rejects.toThrow("refused");
  });
});

describe("discoverBySquads", () => {
  const competition = fx("competition-mar1.html");
  const squad = fx("squad-kacm.html");
  const squadClient = (squadPage) => ({ competitionPage: async () => competition, squadPage });

  it("walks every club's squad and keeps Moroccans, valued or not", async () => {
    const calls = [];
    const { stubs, failed } = await discoverBySquads(
      squadClient(async (clubId, season) => {
        calls.push([clubId, season]);
        return clubId === "4697" ? squad : "<html></html>"; // KACM Marrakech
      }),
      { season: 2026 },
    );
    expect(failed).toEqual([]);
    expect(calls).toHaveLength(16);
    expect(calls.every(([, season]) => season === 2026)).toBe(true);
    expect(stubs.every((s) => s.citizenships.includes("Morocco"))).toBe(true);
    expect(stubs.find((s) => s.name === "Aboubacar Camara")).toBeUndefined(); // Guinea/France
    expect(stubs.find((s) => s.name === "Anass Rachak")).toMatchObject({
      marketValue: null, // the player the value lists never show
      position: "GK",
      clubName: "KACM Marrakech", // not the row's "joined from" club
    });
    expect(stubs.every((s) => s.clubName === "KACM Marrakech")).toBe(true);
  });

  it("reports a failed club and an empty competition page; a refusal propagates", async () => {
    const flaky = squadClient(async (clubId) => {
      if (clubId === "6371") throw new Error("502 Bad Gateway"); // FUS Rabat
      return clubId === "4697" ? squad : "<html></html>";
    });
    const { stubs, failed } = await discoverBySquads(flaky, { season: 2026 });
    expect(failed).toEqual(["FUS Rabat"]);
    expect(stubs.length).toBeGreaterThan(20); // the other clubs still count

    const empty = { competitionPage: async () => "<html></html>", squadPage: vi.fn() };
    expect((await discoverBySquads(empty, { season: 2026 })).failed).toEqual(["MAR1"]);
    expect(empty.squadPage).not.toHaveBeenCalled();

    const refusing = squadClient(async () => {
      throw Object.assign(new Error("refused"), { name: "TransfermarktStopError" });
    });
    await expect(discoverBySquads(refusing, { season: 2026 })).rejects.toThrow("refused");
  });
});
