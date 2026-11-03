const { chromium } = require("playwright");
const fs = require("node:fs");
const path = require("node:path");
const { chromeUserAgent } = require("../../lib/userAgent");
const { envNumber } = require("../../lib/env");

// The www host serves the same API the website itself calls; api.sofascore.com now
// answers 403 to direct browser navigation (verified Oct 2026).
const API = "https://www.sofascore.com/api/v1";
// Player photos come from SofaScore's image CDN (the www host refuses them).
const IMG = "https://img.sofascore.com/api/v1";
const DATA_DIR = path.join(__dirname, "..", "..", "data");
const SESSION_PATH = path.join(DATA_DIR, "sofa-session.json");
// After a refusal, no data-API request is made until this file's `until` passes, so a
// re-run (or a scheduled one) can't deepen a block.
const COOLDOWN_PATH = path.join(DATA_DIR, "sofa-cooldown.json");
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const randInt = (min, max) => min + Math.floor(Math.random() * (max - min + 1));

// Thrown when SofaScore keeps refusing us (403/429 after retries) or the per-run
// request budget is spent. Callers should stop the whole run, not move on to the next
// player — hammering through hundreds of refusals is what gets an IP flagged.
class SofascoreStopError extends Error {
  constructor(message, reason) {
    super(message);
    this.name = "SofascoreStopError";
    this.reason = reason; // "blocked" | "budget" | "cooldown" | "offline"
  }
}

// No internet (DNS/connection gone): retrying player after player can't help — stop.
const OFFLINE =
  /net::ERR_(NAME_NOT_RESOLVED|INTERNET_DISCONNECTED|NETWORK_CHANGED|ADDRESS_UNREACHABLE|NETWORK_IO_SUSPENDED)/;
// The browser died under us (e.g. the PC slept): relaunch it instead of failing every call.
const BROWSER_GONE = /Target page, context or browser has been closed|browser has disconnected/i;

// For per-player loops: if `err` is a stop, record its reason on `counts`, log it, and
// return true so the caller breaks out (what was stored so far is kept).
function handleStop(err, counts, tag) {
  if (!(err instanceof SofascoreStopError)) return false;
  counts.stopped = err.reason;
  console.error(`[${tag}] ✋ STOPPED: ${err.message}`);
  return true;
}

// SofaScore is Cloudflare-protected: plain fetch/axios => 403. The working access
// is to drive headless Chromium straight at the JSON API and read the body. One
// browser context is reused across calls. To stay under the radar we: send a real
// browser user agent, throttle with random jitter plus an occasional longer
// "reading" pause, persist the browser session (cookies) between runs so we reuse
// one Cloudflare clearance, back off hard on 429, cap requests per run, stop the run
// outright when refused instead of retrying player after player, and then stay away
// for a cooldown period. (A ~1,200-request run at ~1.5 s/request got us refused in
// Oct 2026 — hence the slower defaults and smaller budget.)
class SofascoreClient {
  constructor(opts = {}) {
    this.base = opts.base || API;
    this.delay = opts.delay ?? 2000;
    this.jitter = opts.jitter ?? this.delay; // random extra wait, 0..jitter
    // Every `breakEvery` requests (randomized range), pause for `breakMs` (range); null = off.
    this.breakEvery = opts.breakEvery === undefined ? [30, 60] : opts.breakEvery;
    this.breakMs = opts.breakMs ?? [30000, 90000];
    this.maxRequests = opts.maxRequests ?? envNumber("SOFA_MAX_REQUESTS", 1200);
    this.cooldownHours = opts.cooldownHours ?? envNumber("SOFA_COOLDOWN_HOURS", 6);
    this.cooldownPath = opts.cooldownPath === undefined ? COOLDOWN_PATH : opts.cooldownPath;
    this.timeout = opts.timeout ?? 30000;
    this.retries = opts.retries ?? 3;
    this.backoff = opts.backoff ?? 1500; // ms, × attempt, for transient errors
    this.cooldown = opts.cooldown ?? 20000; // ms, longer pause when rate-limited (429)
    this.sessionPath = opts.sessionPath === undefined ? SESSION_PATH : opts.sessionPath;
    this._launch = opts.launch || (() => chromium.launch({ headless: true }));
    this._browser = null;
    this._context = null;
    this._page = null;
    this._nextAt = 0;
    this.requests = 0;
    this._nextBreakAt = this.breakEvery ? randInt(...this.breakEvery) : Infinity;
  }

  async open() {
    if (this._browser) return;
    this._browser = await this._launch();
    // UA of the *actual* engine version, minus "HeadlessChrome": a mismatch with the
    // client-hint headers Chromium sends would be an easy bot tell.
    const ctxOpts = { userAgent: chromeUserAgent(this._browser.version()), locale: "en-US" };
    if (this.sessionPath && fs.existsSync(this.sessionPath)) {
      ctxOpts.storageState = this.sessionPath; // reuse prior Cloudflare clearance
    }
    this._context = await this._browser.newContext(ctxOpts);
    this._page = await this._context.newPage();
  }

  async close() {
    if (!this._browser) return;
    try {
      if (this.sessionPath && this._context) {
        fs.mkdirSync(path.dirname(this.sessionPath), { recursive: true });
        await this._context.storageState({ path: this.sessionPath });
      }
    } catch {
      /* best-effort session save */
    }
    await this._browser.close();
    this._browser = null;
    this._context = null;
    this._page = null;
  }

  // Drop a dead browser (no session save — there's nothing left to save) so the next
  // call relaunches it.
  async _discard() {
    const browser = this._browser;
    this._browser = this._context = this._page = null;
    await browser?.close().catch(() => {});
  }

  // After a failed request: relaunch a dead browser; turn "no internet" into a stop.
  async _recover(err) {
    if (BROWSER_GONE.test(err.message)) await this._discard();
    return OFFLINE.test(err.message)
      ? new SofascoreStopError(
          `No internet connection (${err.message.match(OFFLINE)[0]})`,
          "offline",
        )
      : err;
  }

  // When a refusal's cooldown ends (ms timestamp), or 0 if none is recorded.
  blockedUntil() {
    try {
      return Date.parse(JSON.parse(fs.readFileSync(this.cooldownPath, "utf8")).until) || 0;
    } catch {
      return 0; // no file / unreadable: no cooldown
    }
  }

  // Remember a refusal so no data-API request is made for `cooldownHours`.
  _recordRefusal(err) {
    if (!this.cooldownPath || err.reason !== "blocked") return err;
    const until = new Date(Date.now() + this.cooldownHours * 3600e3).toISOString();
    try {
      fs.mkdirSync(path.dirname(this.cooldownPath), { recursive: true });
      fs.writeFileSync(this.cooldownPath, JSON.stringify({ until, reason: err.message }, null, 2));
    } catch (writeErr) {
      // The run still stops; only the protection for the *next* run is lost.
      console.warn(`[sofa] could not save cooldown to ${this.cooldownPath}: ${writeErr.message}`);
    }
    return err;
  }

  // Spend one request from the budget; take a longer pause now and then.
  async _pace() {
    if (this.requests >= this.maxRequests) {
      throw new SofascoreStopError(
        `SofaScore request budget reached (${this.maxRequests}); stopping this run`,
        "budget",
      );
    }
    this.requests += 1;
    if (this.requests >= this._nextBreakAt) {
      this._nextBreakAt = this.requests + randInt(...this.breakEvery);
      await sleep(randInt(...this.breakMs));
    }
    await this._throttle();
  }

  _throttle() {
    const now = Date.now();
    const jitter = this.jitter ? Math.floor(Math.random() * this.jitter) : 0;
    const wait = Math.max(0, this._nextAt - now) + jitter;
    this._nextAt = Math.max(now, this._nextAt) + this.delay + jitter;
    return wait > 0 ? sleep(wait) : Promise.resolve();
  }

  // GET a JSON API path. Returns parsed JSON. A 404 (e.g. player didn't feature in
  // a match) resolves to its error body. Retries transient errors; on 429 waits a
  // long cooldown; a persistent 403/429 throws SofascoreStopError (we're refused).
  async getJson(path) {
    const until = this.cooldownPath ? this.blockedUntil() : 0;
    if (until > Date.now()) {
      throw new SofascoreStopError(
        `SofaScore cooldown after a refusal — not contacting it until ${new Date(until).toLocaleString()}`,
        "cooldown",
      );
    }
    const url = path.startsWith("http") ? path : `${this.base}${path}`;
    let lastErr;
    for (let attempt = 1; attempt <= this.retries; attempt++) {
      await this._pace();
      try {
        await this.open(); // per attempt: relaunches a browser that died
        const resp = await this._page.goto(url, {
          waitUntil: "domcontentloaded",
          timeout: this.timeout,
        });
        const status = resp?.status();
        const body = await this._page.evaluate(() => document.body.innerText);
        let json = null;
        try {
          json = JSON.parse(body);
        } catch {
          /* non-JSON body */
        }
        if (status === 429 || status === 403 || status >= 500) {
          const refused = status === 429 || status === 403;
          lastErr = refused
            ? new SofascoreStopError(`SofaScore refused us (${status}) for ${url}`, "blocked")
            : new Error(`SofaScore ${status} for ${url}`);
          if (attempt < this.retries) {
            await sleep(status === 429 ? this.cooldown : this.backoff * attempt);
            continue;
          }
          throw lastErr;
        }
        return json;
      } catch (err) {
        if (err instanceof SofascoreStopError) throw this._recordRefusal(err);
        const recovered = await this._recover(err);
        if (attempt === this.retries) throw recovered;
        lastErr = recovered;
        await sleep(this.backoff * attempt);
      }
    }
    throw lastErr;
  }

  searchAll(query) {
    return this.getJson(`/search/all?q=${encodeURIComponent(query)}`);
  }

  playerEvents(playerId, page = 0) {
    return this.getJson(`/player/${playerId}/events/last/${page}`);
  }

  matchStats(eventId, playerId) {
    return this.getJson(`/event/${eventId}/player/${playerId}/statistics`);
  }

  // Fetch a binary asset (e.g. a player photo) as a Buffer; null on 404. Assets come
  // from the image CDN, so the data-API cooldown neither applies nor gets recorded.
  async getImageBytes(path) {
    await this._pace();
    const url = path.startsWith("http") ? path : `${this.base}${path}`;
    let resp;
    try {
      await this.open();
      resp = await this._page.goto(url, { waitUntil: "domcontentloaded", timeout: this.timeout });
    } catch (err) {
      throw await this._recover(err); // dead browser relaunches next call; offline stops
    }
    const status = resp?.status();
    if (status === 403 || status === 429)
      throw new SofascoreStopError(`SofaScore refused us (${status}) for ${url}`, "blocked");
    if (status >= 500) throw new Error(`SofaScore ${status} for ${url}`);
    if (status === 404) return null;
    return resp.body();
  }

  playerImage(id) {
    return this.getImageBytes(`${IMG}/player/${id}/image`);
  }

  // Tournaments + seasons a player has statistics for.
  playerSeasons(id) {
    return this.getJson(`/player/${id}/statistics/seasons`);
  }

  // Aggregate stats for a player in one tournament + season (incl. average rating).
  playerSeasonOverall(id, utId, seasonId) {
    return this.getJson(
      `/player/${id}/unique-tournament/${utId}/season/${seasonId}/statistics/overall`,
    );
  }
}

module.exports = { SofascoreClient, SofascoreStopError, handleStop, API, IMG };
