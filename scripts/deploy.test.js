import { mkdtempSync, mkdirSync, writeFileSync, rmSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkPublicBuild, pruneUnusedPhotos } from "./deploy.js";

// The real headers file, so the tests also guard what we actually ship.
const HEADERS = readFileSync(join(process.cwd(), "web", "public", "_headers"), "utf8");

// Build a throwaway site folder from { "relative/path": "content" } (+ real _headers).
const dirs = [];
function site(files, { headers = HEADERS } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "atlas-site-"));
  dirs.push(dir);
  const all = headers == null ? files : { _headers: headers, ...files };
  for (const [rel, content] of Object.entries(all)) {
    mkdirSync(join(dir, rel, ".."), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("checkPublicBuild", () => {
  it("accepts a photo-free site with external code and counts its files", () => {
    const dir = site({
      "index.html": '<link rel="stylesheet" href="/_astro/a.css"><span>AB</span>',
      "browse/index.html": '<script type="module" src="/_astro/b.js"></script>',
      "_astro/a.css": "body{}",
      "_astro/b.js": "1",
    });
    expect(checkPublicBuild(dir)).toBe(5); // incl. _headers
  });

  it("refuses a build without a home page", () => {
    expect(() => checkPublicBuild(site({ "fr/index.html": "x" }))).toThrow(/No index.html/);
  });

  it("refuses a build without the security headers", () => {
    expect(() => checkPublicBuild(site({ "index.html": "ok" }, { headers: null }))).toThrow(
      /_headers lacks Content-Security-Policy/,
    );
    const weak = "/*\n  X-Frame-Options: DENY\n";
    expect(() => checkPublicBuild(site({ "index.html": "ok" }, { headers: weak }))).toThrow(
      /lacks Content-Security-Policy, Strict-Transport-Security, X-Content-Type-Options/,
    );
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

  it.each([
    ["<script>alert(1)</script>", /inline <script>/],
    ['<script type="module">x()</script>', /inline <script>/],
    ["<style>body{}</style>", /inline <style>/],
    ['<div style="color:red">', /style= attribute/],
    ['<button onclick="x()">', /inline event handler/],
    ['<a href="javascript:x()">', /javascript: URL/],
  ])("refuses inline code the CSP would block: %s", (html, why) => {
    const dir = site({ "index.html": html });
    expect(() => checkPublicBuild(dir)).toThrow(why);
  });

  it("accepts free photos that a page shows (and credits)", () => {
    const dir = site({ "index.html": '<img src="/photos/7.jpg">', "photos/7.jpg": "img" });
    expect(checkPublicBuild(dir)).toBe(3);
  });

  it("refuses a free photo no page shows, or a non-image in photos/", () => {
    const unused = site({ "index.html": "ok", "photos/7.jpg": "img" });
    expect(() => checkPublicBuild(unused)).toThrow(/shown nowhere/);
    const odd = site({ "index.html": '<a href="/photos/x.svg">', "photos/x.svg": "<svg>" });
    expect(() => checkPublicBuild(odd)).toThrow(/isn't an image/);
  });
});

describe("pruneUnusedPhotos", () => {
  it("removes photos no page references and keeps the rest", () => {
    const dir = site({
      "index.html": '<img src="/photos/7.jpg">',
      "photos/7.jpg": "img",
      "photos/8.jpg": "img",
    });
    expect(pruneUnusedPhotos(dir)).toBe(1);
    expect(existsSync(join(dir, "photos", "7.jpg"))).toBe(true);
    expect(existsSync(join(dir, "photos", "8.jpg"))).toBe(false);
    expect(pruneUnusedPhotos(site({ "index.html": "ok" }))).toBe(0); // no photos dir
  });
});
