import { readFileSync } from "fs";
import { join } from "path";
import { parseList, parseLastPage, discoverByNation, TM_POSITION_IDS } from "./discover.js";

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
