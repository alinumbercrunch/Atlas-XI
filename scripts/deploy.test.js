import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPublicBuild } from "./deploy.js";

// Build a throwaway site folder from { "relative/path": "content" }.
const dirs = [];
function site(files) {
  const dir = mkdtempSync(join(tmpdir(), "atlas-site-"));
  dirs.push(dir);
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("checkPublicBuild", () => {
  it("accepts a photo-free site and counts its files", () => {
    const dir = site({
      "index.html": "<span>AB</span>",
      "fr/index.html": "<span>AB</span>",
      "_astro/app.css": "body{}",
    });
    expect(checkPublicBuild(dir)).toBe(3);
  });

  it("refuses a build without a home page", () => {
    expect(() => checkPublicBuild(site({ "fr/index.html": "x" }))).toThrow(/No index.html/);
  });

  it("refuses to publish player photos", () => {
    const dir = site({ "index.html": "ok", "players/123.webp": "img" });
    expect(() => checkPublicBuild(dir)).toThrow(/player photos found/);
  });

  it("refuses a page that still references a photo", () => {
    const dir = site({
      "index.html": "ok",
      "player/1/index.html": '<img src="/players/123.webp">',
    });
    expect(() => checkPublicBuild(dir)).toThrow(/references a player photo/);
  });
});
