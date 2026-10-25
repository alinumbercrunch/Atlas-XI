const { parseHtml } = require("../../lib/parseHtml");
const { parseMarketValue, mapPosition } = require("./parse");

// Transfermarkt's "most valuable players" list filtered by nationality is our
// targeted discovery source: it includes dual-nationals whose Moroccan citizenship
// is tagged, ranked by market value, paginated 25/page. TM serves at most 20 pages
// (500 players) of one list, which silently cut off everyone below ~€200k — so we walk
// one list per position instead; each is well under the cap, so value never filters.
const MOROCCO_LAND_ID = 107;
// TM spielerposition_id: GK, sweeper, CB, LB, RB, DM, CM, RM, LM, AM, LW, RW, SS, CF.
const TM_POSITION_IDS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14];
const TM_LIST_PAGE_CAP = 20;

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
        if (err.name === "TransfermarktStopError") throw err;
        failedPositions.push(positionId);
        console.warn(`[tm]   ! position ${positionId} page ${page}: ${err.message.split("\n")[0]}`);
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

module.exports = {
  parseList,
  parseLastPage,
  discoverByNation,
  MOROCCO_LAND_ID,
  TM_POSITION_IDS,
};
