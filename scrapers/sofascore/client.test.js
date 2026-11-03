import { mkdtempSync, existsSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { SofascoreClient, SofascoreStopError, handleStop, IMG } from "./client.js";

// A client wired to a fake page (no browser): goto() answers with the given statuses.
function stubClient(statuses, opts = {}) {
  const client = new SofascoreClient({
    delay: 0,
    jitter: 0,
    backoff: 0,
    cooldown: 0,
    breakEvery: null,
    sessionPath: null,
    cooldownPath: null,
    ...opts,
  });
  let i = 0;
  client._browser = { close: async () => {} }; // skip open()
  client.urls = [];
  client._page = {
    goto: async (url) => {
      client.urls.push(url);
      const status = statuses[Math.min(i++, statuses.length - 1)];
      return { status: () => status };
    },
    evaluate: async () => '{"ok":true}',
  };
  return client;
}

describe("SofascoreClient safeguards", () => {
  it("returns JSON on success and counts requests", async () => {
    const c = stubClient([200]);
    expect(await c.getJson("/x")).toEqual({ ok: true });
    expect(c.requests).toBe(1);
  });

  it("retries a transient refusal, then succeeds", async () => {
    const c = stubClient([429, 200]);
    expect(await c.getJson("/x")).toEqual({ ok: true });
    expect(c.requests).toBe(2);
  });

  it("stops the run (SofascoreStopError 'blocked') on a persistent 403", async () => {
    const c = stubClient([403], { retries: 3 });
    const err = await c.getJson("/x").catch((e) => e);
    expect(err).toBeInstanceOf(SofascoreStopError);
    expect(err.reason).toBe("blocked");
    expect(c.requests).toBe(3);
  });

  it("enforces the per-run request budget", async () => {
    const c = stubClient([200], { maxRequests: 2 });
    await c.getJson("/a");
    await c.getJson("/b");
    const err = await c.getJson("/c").catch((e) => e);
    expect(err).toBeInstanceOf(SofascoreStopError);
    expect(err.reason).toBe("budget");
    expect(c.requests).toBe(2);
  });

  it("still throws a plain error (not a stop) on a persistent 5xx", async () => {
    const c = stubClient([503], { retries: 2 });
    const err = await c.getJson("/x").catch((e) => e);
    expect(err).not.toBeInstanceOf(SofascoreStopError);
    expect(err.message).toMatch(/503/);
  });
});

describe("SofascoreClient pacing", () => {
  it("takes a longer pause every few requests", async () => {
    vi.useFakeTimers();
    try {
      const c = stubClient([200], { breakEvery: [2, 2], breakMs: [5000, 5000] });
      await c.getJson("/a");
      let done = false;
      const second = c.getJson("/b").then(() => (done = true));
      await vi.advanceTimersByTimeAsync(4999);
      expect(done).toBe(false); // still on its break
      await vi.advanceTimersByTimeAsync(1);
      await second;
      expect(done).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

// Each cooldown test gets its own temp folder, removed afterwards.
const tmpDirs = [];
const tmpCooldown = () => {
  const dir = mkdtempSync(join(tmpdir(), "sofa-"));
  tmpDirs.push(dir);
  return join(dir, "cooldown.json");
};
afterEach(() => {
  for (const dir of tmpDirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("handleStop", () => {
  it("records a stop's reason and tells the loop to break; ignores other errors", () => {
    const counts = {};
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(handleStop(new SofascoreStopError("refused", "blocked"), counts, "t")).toBe(true);
    expect(counts.stopped).toBe("blocked");
    expect(handleStop(new Error("timeout"), counts, "t")).toBe(false);
    spy.mockRestore();
  });
});

describe("SofascoreClient cooldown after a refusal", () => {
  it("records a cooldown on a refusal and then makes no requests at all", async () => {
    const cooldownPath = tmpCooldown();
    const c = stubClient([403], { retries: 1, cooldownPath });
    await c.getJson("/x").catch(() => {});
    expect(existsSync(cooldownPath)).toBe(true);
    expect(c.blockedUntil()).toBeGreaterThan(Date.now() + 5 * 3600e3); // ~6 h

    const next = stubClient([200], { cooldownPath }); // e.g. the next scheduled run
    const err = await next.getJson("/y").catch((e) => e);
    expect(err).toBeInstanceOf(SofascoreStopError);
    expect(err.reason).toBe("cooldown");
    expect(next.urls).toEqual([]); // never contacted SofaScore
  });

  it("resumes once the cooldown has passed", async () => {
    const cooldownPath = tmpCooldown();
    writeFileSync(cooldownPath, JSON.stringify({ until: "2000-01-01T00:00:00Z" }));
    const c = stubClient([200], { cooldownPath });
    expect(await c.getJson("/x")).toEqual({ ok: true });
  });

  it("does not record a cooldown for an exhausted budget", async () => {
    const cooldownPath = tmpCooldown();
    const c = stubClient([200], { maxRequests: 0, cooldownPath });
    await c.getJson("/x").catch(() => {});
    expect(existsSync(cooldownPath)).toBe(false);
  });
});

describe("player photos", () => {
  it("come from the image CDN and ignore the data-API cooldown", async () => {
    const cooldownPath = tmpCooldown();
    writeFileSync(cooldownPath, JSON.stringify({ until: "2999-01-01T00:00:00Z" }));
    const c = stubClient([200], { cooldownPath });
    c._page.goto = async (url) => {
      c.urls.push(url);
      return { status: () => 200, body: async () => Buffer.from("img") };
    };
    expect(String(await c.playerImage(42))).toBe("img");
    expect(c.urls).toEqual([`${IMG}/player/42/image`]);
  });
});

describe("SofascoreClient resilience", () => {
  it("stops the run as 'offline' when there's no internet — and records no cooldown", async () => {
    const cooldownPath = tmpCooldown();
    const c = stubClient([200], { retries: 2, cooldownPath });
    c._page.goto = async () => {
      throw new Error("page.goto: net::ERR_NAME_NOT_RESOLVED at https://www.sofascore.com/x");
    };
    const err = await c.getJson("/x").catch((e) => e);
    expect(err).toBeInstanceOf(SofascoreStopError);
    expect(err.reason).toBe("offline");
    expect(existsSync(cooldownPath)).toBe(false); // SofaScore didn't refuse us
  });

  it("relaunches a browser that died (e.g. the PC slept) and carries on", async () => {
    const freshPage = {
      goto: async () => ({ status: () => 200 }),
      evaluate: async () => '{"ok":true}',
    };
    const launch = vi.fn(async () => ({
      version: () => "149.0.0.0",
      close: async () => {},
      newContext: async () => ({ newPage: async () => freshPage }),
    }));
    const c = stubClient([200], { launch });
    c._page.goto = async () => {
      throw new Error("page.goto: Target page, context or browser has been closed");
    };
    expect(await c.getJson("/x")).toEqual({ ok: true });
    expect(launch).toHaveBeenCalledTimes(1);
  });
});
