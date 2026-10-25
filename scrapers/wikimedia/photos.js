// Freely-licensed player photos from Wikimedia Commons, for the public site (SofaScore's
// photos are local-only). Players are matched exactly — Wikidata stores each footballer's
// Transfermarkt ID (P2446) and photo (P18) — so there is no name guessing. Only free
// licences (CC0 / public domain / CC BY / CC BY-SA) are kept, with the author and licence
// stored for the attribution those licences require.
//
// Polite by design, per Wikimedia's policies: an honest User-Agent with contact details
// (no browser disguise), ~1 request/s, batched lookups (200 ids per query, 50 files per
// info request), a 30-day recheck window, and a stop on 403/429.
//
// Usage:  node scrapers/wikimedia/photos.js     (env FORCE=1 rechecks everyone)
const fs = require("node:fs");
const path = require("node:path");
const { getDb, initSchema } = require("../../db");

const USER_AGENT =
  "AtlasXI/1.0 (https://atlas-xi.pages.dev; https://github.com/alinumbercrunch/Atlas-XI)";
const SPARQL_URL = "https://query.wikidata.org/sparql";
const COMMONS_API = "https://commons.wikimedia.org/w/api.php";
const PHOTOS_DIR = path.join(__dirname, "..", "..", "web", "public", "photos");
const RECHECK_DAYS = 30;
const SPARQL_BATCH = 200;
const INFO_BATCH = 50; // Commons API limit for titles per request
const THUMB_WIDTH = 256;
const MAX_BYTES = 2 * 1024 * 1024;
const IMAGE_TYPES = { "image/jpeg": "jpg", "image/png": "png", "image/webp": "webp" };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const chunks = (arr, n) =>
  Array.from({ length: Math.ceil(arr.length / n) }, (_, i) => arr.slice(i * n, i * n + n));

class WikimediaStopError extends Error {
  constructor(message) {
    super(message);
    this.name = "WikimediaStopError";
  }
}

// --- pure helpers (tested against saved fixtures) --------------------------------------

// SPARQL for the photos of these Transfermarkt ids. Only digit strings are interpolated.
function photosQuery(tmIds) {
  const values = tmIds.filter((id) => /^\d+$/.test(String(id))).map((id) => `"${id}"`);
  return `SELECT ?tm ?image WHERE { VALUES ?tm { ${values.join(" ")} } ?p wdt:P2446 ?tm; wdt:P18 ?image. }`;
}

// Map tmId -> Commons title ("File:…"), first image per player.
function parseSparql(json) {
  const out = new Map();
  for (const b of json?.results?.bindings || []) {
    const tm = b.tm?.value;
    const url = b.image?.value;
    if (!tm || !url || out.has(tm)) continue;
    out.set(tm, `File:${decodeURIComponent(url.split("/").pop()).replace(/_/g, " ")}`);
  }
  return out;
}

const FREE_LICENSE = /^(cc0|cc[ -]by(-sa)?[ -]\d|public domain|pd\b)/i;
const isFreeLicense = (name) => FREE_LICENSE.test(String(name || "").trim());

// Commons gives the author as HTML: keep the text only (it is shown as plain text).
function plainText(html) {
  const entities = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };
  return String(html || "")
    .replace(/<[^>]*>/g, "")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => entities[e])
    .replace(/\s+/g, " ")
    .trim();
}

// An https URL on one of the given hosts (or subdomains), else null.
function safeUrl(raw, hosts) {
  try {
    const u = new URL(String(raw).startsWith("//") ? `https:${raw}` : raw);
    const ok =
      u.protocol === "https:" &&
      (!hosts || hosts.some((h) => u.hostname === h || u.hostname.endsWith(`.${h}`)));
    return ok ? u.href : null;
  } catch {
    return null;
  }
}

// Map title -> { thumbUrl, pageUrl, artist, license, licenseUrl } from a Commons
// imageinfo response (formatversion=2). Entries with unusable URLs are dropped.
function parseImageInfo(json) {
  const out = new Map();
  for (const page of json?.query?.pages || []) {
    const info = page.imageinfo?.[0];
    const meta = info?.extmetadata || {};
    const thumbUrl = safeUrl(info?.thumburl, ["wikimedia.org"]);
    const pageUrl = safeUrl(info?.descriptionurl, ["wikimedia.org"]);
    if (!thumbUrl || !pageUrl) continue;
    out.set(page.title, {
      thumbUrl,
      pageUrl,
      artist: plainText(meta.Artist?.value) || "Unknown author",
      license: plainText(meta.LicenseShortName?.value),
      licenseUrl: safeUrl(meta.LicenseUrl?.value),
    });
  }
  return out;
}

// --- network -----------------------------------------------------------------------------

class WikimediaClient {
  constructor({ fetchImpl = fetch, delay = 1000, retries = 3, backoff = 2000 } = {}) {
    Object.assign(this, { fetchImpl, delay, retries, backoff });
    this._nextAt = 0;
  }

  async _fetch(url, init = {}) {
    let lastErr;
    for (let attempt = 1; attempt <= this.retries; attempt++) {
      const wait = Math.max(0, this._nextAt - Date.now());
      this._nextAt = Date.now() + wait + this.delay;
      if (wait) await sleep(wait);
      const res = await this.fetchImpl(url, {
        ...init,
        headers: { "User-Agent": USER_AGENT, ...init.headers },
        signal: AbortSignal.timeout(20000),
      }).catch((err) => err);
      if (res instanceof Error)
        lastErr = res; // network error: retry
      else if (res.status === 403 || res.status === 429) {
        throw new WikimediaStopError(`Wikimedia refused us (${res.status}) for ${url}`);
      } else if (res.status >= 500) lastErr = new Error(`Wikimedia ${res.status} for ${url}`);
      else if (!res.ok) throw new Error(`Wikimedia ${res.status} for ${url}`);
      else return res;
      if (attempt < this.retries) await sleep(this.backoff * attempt);
    }
    throw lastErr;
  }

  async photos(tmIds) {
    const res = await this._fetch(SPARQL_URL, {
      method: "POST",
      headers: {
        Accept: "application/sparql-results+json",
        "Content-Type": "application/x-www-form-urlencoded",
      },
      body: new URLSearchParams({ query: photosQuery(tmIds) }),
    });
    return parseSparql(await res.json());
  }

  async imageInfo(titles) {
    const params = new URLSearchParams({
      action: "query",
      format: "json",
      formatversion: "2",
      prop: "imageinfo",
      iiprop: "url|extmetadata",
      iiurlwidth: String(THUMB_WIDTH),
      iiextmetadatafilter: "LicenseShortName|LicenseUrl|Artist",
      titles: titles.join("|"),
      maxlag: "5",
    });
    return parseImageInfo(await (await this._fetch(`${COMMONS_API}?${params}`)).json());
  }

  // Download a thumbnail: image types only, size-capped. Returns { bytes, ext }.
  async download(url) {
    const res = await this._fetch(url);
    const ext = IMAGE_TYPES[(res.headers.get("content-type") || "").split(";")[0].trim()];
    if (!ext) throw new Error(`Not an image (${res.headers.get("content-type")}): ${url}`);
    const bytes = Buffer.from(await res.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_BYTES) throw new Error(`Bad image size: ${url}`);
    return { bytes, ext };
  }
}

// --- run -----------------------------------------------------------------------------

function playersDue(db, { force = false, now = Date.now() } = {}) {
  const cutoff = new Date(now - RECHECK_DAYS * 86400e3).toISOString();
  return db
    .prepare(
      `SELECT p.id, p.transfermarkt_id AS tmId, ph.title, ph.file
       FROM players p LEFT JOIN player_photos ph ON ph.player_id = p.id
       WHERE p.eligibility_status IN ('eligible', 'review') AND p.transfermarkt_id IS NOT NULL
         ${force ? "" : "AND (ph.checked_at IS NULL OR ph.checked_at < @cutoff)"}`,
    )
    .all({ cutoff });
}

async function run({
  db = null,
  client = new WikimediaClient(),
  force = false,
  now = Date.now(),
  outDir = PHOTOS_DIR,
} = {}) {
  const ownsDb = !db;
  db = db || initSchema(getDb());
  const players = playersDue(db, { force, now });
  console.log(`[photos] checking ${players.length} players on Wikidata/Commons…`);
  const counts = { checked: 0, withPhoto: 0, downloaded: 0, notFree: 0, failed: 0 };
  const save = db.prepare(
    `INSERT INTO player_photos (player_id, file, title, page_url, artist, license, license_url, checked_at)
     VALUES (@player_id, @file, @title, @page_url, @artist, @license, @license_url, @checked_at)
     ON CONFLICT(player_id) DO UPDATE SET file = excluded.file, title = excluded.title,
       page_url = excluded.page_url, artist = excluded.artist, license = excluded.license,
       license_url = excluded.license_url, checked_at = excluded.checked_at`,
  );
  const checkedAt = new Date(now).toISOString();
  const removeFile = (file) => file && fs.rmSync(path.join(outDir, file), { force: true });

  try {
    const titles = new Map();
    for (const batch of chunks(players, SPARQL_BATCH)) {
      for (const [tm, title] of await client.photos(batch.map((p) => p.tmId)))
        titles.set(tm, title);
    }
    const infos = new Map();
    for (const batch of chunks([...new Set(titles.values())], INFO_BATCH)) {
      for (const [title, info] of await client.imageInfo(batch)) infos.set(title, info);
    }

    fs.mkdirSync(outDir, { recursive: true });
    for (const p of players) {
      const title = titles.get(p.tmId);
      const info = title && infos.get(title);
      const free = info && isFreeLicense(info.license);
      if (info && !free) counts.notFree += 1;
      const row = {
        player_id: p.id,
        file: null,
        title: free ? title : null,
        page_url: free ? info.pageUrl : null,
        artist: free ? info.artist : null,
        license: free ? info.license : null,
        license_url: free ? info.licenseUrl : null,
        checked_at: checkedAt,
      };
      try {
        if (free) {
          const kept = p.title === title && p.file && fs.existsSync(path.join(outDir, p.file));
          if (kept) row.file = p.file;
          else {
            const { bytes, ext } = await client.download(info.thumbUrl);
            row.file = `${p.id}.${ext}`;
            if (p.file && p.file !== row.file) removeFile(p.file);
            fs.writeFileSync(path.join(outDir, row.file), bytes);
            counts.downloaded += 1;
          }
          counts.withPhoto += 1;
        } else removeFile(p.file); // photo gone or no longer free: stop showing it
        save.run(row);
        counts.checked += 1;
      } catch (err) {
        if (err instanceof WikimediaStopError) throw err;
        counts.failed += 1; // row left as-is: retried next run
        console.warn(`[photos]   ! player ${p.id}: ${err.message}`);
      }
    }
  } catch (err) {
    if (!(err instanceof WikimediaStopError)) throw err;
    counts.stopped = "blocked";
    console.error(`[photos] ✋ STOPPED: ${err.message}`);
  }

  console.log("[photos] done:", JSON.stringify(counts));
  if (ownsDb) db.close();
  return counts;
}

module.exports = {
  run,
  WikimediaClient,
  WikimediaStopError,
  photosQuery,
  parseSparql,
  parseImageInfo,
  isFreeLicense,
  plainText,
  safeUrl,
  PHOTOS_DIR,
  USER_AGENT,
};

if (require.main === module) {
  run({ force: process.env.FORCE === "1" }).catch((e) => {
    console.error("[photos] fatal:", e);
    process.exit(1);
  });
}
