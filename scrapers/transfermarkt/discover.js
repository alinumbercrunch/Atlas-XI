const { parseHtml } = require("../../lib/parseHtml");
const { parseMarketValue, mapPosition } = require("./parse");
const { parseLeagueClubLinks } = require("./competitions");
const { currentSeason } = require("../../lib/season");

// Transfermarkt's "most valuable players" list filtered by nationality is our
// targeted discovery source: it includes dual-nationals whose Moroccan citizenship
// is tagged, ranked by market value, paginated 25/page. TM serves at most 20 pages
// (500 players) of one list, which silently cut off everyone below ~€200k — so we walk
// one list per position instead; each is well under the cap, so value never filters.
const MOROCCO_LAND_ID = 107;
// TM spielerposition_id: GK, sweeper, CB, LB, RB, DM, CM, RM, LM, AM, LW, RW, SS, CF.
const TM_POSITION_IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
const TM_LIST_PAGE_CAP = 20;
// The value lists also skip every player *without* a market value — many young and
// fringe Botola players — so discovery walks these competitions' squads as well.
const SQUAD_COMPETITIONS = ["MAR1"];

const isStop = (err) => err?.name === "TransfermarktStopError";
const firstLine = (err) => String(err?.message ?? err).split("\n")[0];

// Parse one page of the most-valuable list into player stubs.
function parseList(html) {
  const $ = parseHtml(html);
  const out = [];
  $("table.items > tbody > tr").each((i, tr) => {
    const a = $(tr).find("table.inline-table td.hauptlink a").first();
    const name = a.text().trim();
    const m = (a.attr("href") || "").match(/\/([^/]+)\/profil\/spieler\/(\d+)/);
    if (!name || !m) return;
    const positionRaw = $(tr).find("table.inline-table tr").eq(1).find("td").text().trim() || null;
    const citizenships = $(tr)
      .find("img.flaggenrahmen")
      .map((k, el) => $(el).attr("title"))
      .get()
      .filter(Boolean);
    const clubName = $(tr).find("td.zentriert a img").attr("alt") || null;
    const marketValue = parseMarketValue($(tr).find("td.rechts").last().text());
    out.push({
      name,
      slug: m[1],
      tmId: m[2],
      positionRaw,
      position: mapPosition(positionRaw),
      citizenships,
      clubName,
      marketValue,
    });
  });
  return out;
}

// Highest page number referenced by the pagination controls (1 if none).
function parseLastPage(html) {
  const $ = parseHtml(html);
  let last = 1;
  $("a").each((i, el) => {
    const mm = ($(el).attr("href") || "").match(/[?&]page=(\d+)/);
    if (mm) last = Math.max(last, Number(mm[1]));
  });
  return last;
}

// Walk every position's list for a nationality. Returns { stubs, failedPositions }:
// de-duplicated stubs, plus the positions whose list broke off on an error (the rest
// still count). A stop error (refusal) propagates. `client` must expose
// listMostValuable(landId, page, { positionId }) -> html. maxPages bounds each list;
// onProgress(positionId, page, uniqueSoFar).
async function discoverByNation(
  client,
  { landId = MOROCCO_LAND_ID, maxPages = Infinity, onProgress } = {},
) {
  const byId = new Map();
  const failedPositions = [];
  for (const positionId of TM_POSITION_IDS) {
    let lastPage = 1; // re-read on every page: pagination links can be windowed
    for (let page = 1; page <= Math.min(lastPage, maxPages); page++) {
      let html;
      try {
        html = await client.listMostValuable(landId, page, { positionId });
      } catch (err) {
        if (isStop(err)) throw err;
        failedPositions.push(positionId);
        console.warn(`[tm]   ! position ${positionId} page ${page}: ${firstLine(err)}`);
        break;
      }
      const stubs = parseList(html);
      stubs.forEach((s) => byId.set(s.tmId, s));
      lastPage = Math.max(lastPage, parseLastPage(html));
      if (onProgress) onProgress(positionId, page, byId.size);
      if (!stubs.length) break;
    }
    if (lastPage >= TM_LIST_PAGE_CAP) {
      console.warn(`[tm]   position ${positionId} list hit TM's 20-page cap — some players missed`);
    }
  }
  return { stubs: [...byId.values()], failedPositions };
}

// Walk every club squad of the given TM competitions, keeping Moroccan citizens. Returns
// { stubs, failed } (failed: competitions/clubs that broke off); a stop error propagates.
// A squad row's club column is the club a player joined *from*, so each stub takes its
// club from the competition page instead. `client` must expose competitionPage(code,
// season) and squadPage(clubId, season) -> html. onProgress(code, clubName, uniqueSoFar).
async function discoverBySquads(
  client,
  { competitions = SQUAD_COMPETITIONS, season = currentSeason().startYear, onProgress } = {},
) {
  const byId = new Map();
  const failed = [];
  const attempt = async (label, fn) => {
    try {
      return await fn();
    } catch (err) {
      if (isStop(err)) throw err;
      failed.push(label);
      console.warn(`[tm]   ! ${label}: ${firstLine(err)}`);
      return null;
    }
  };
  for (const code of competitions) {
    const clubs = await attempt(code, async () => {
      const found = parseLeagueClubLinks(await client.competitionPage(code, season));
      if (!found.length) throw new Error("no clubs on the competition page (layout changed?)");
      return found;
    });
    for (const club of clubs ?? []) {
      await attempt(club.name, async () => {
        const stubs = parseList(await client.squadPage(club.tmId, season));
        if (!stubs.length) console.warn(`[tm]   ${club.name}: empty squad page`);
        for (const s of stubs) {
          if (s.citizenships.includes("Morocco")) byId.set(s.tmId, { ...s, clubName: club.name });
        }
      });
      if (onProgress) onProgress(code, club.name, byId.size);
    }
  }
  return { stubs: [...byId.values()], failed };
}

module.exports = {
  parseList,
  parseLastPage,
  discoverByNation,
  discoverBySquads,
  SQUAD_COMPETITIONS,
  MOROCCO_LAND_ID,
  TM_POSITION_IDS,
};
