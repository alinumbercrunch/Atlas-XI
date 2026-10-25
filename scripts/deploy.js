// Publish the public site to Cloudflare Pages: build with ATLAS_PUBLIC=1 into
// web/dist-public (initials instead of SofaScore's photos), drop the photo folder Astro
// copies from public/, verify no photo is left or referenced, then upload.
//
// Usage:  npm run deploy                  (after a one-time `npx wrangler login`)
//         npm run deploy -- --dry-run     build + verify only, upload nothing
//   env CF_PAGES_PROJECT=name   Cloudflare Pages project (default "atlas-xi")
const { spawnSync } = require("node:child_process");
const fs = require("node:fs");
const path = require("node:path");

const ROOT = path.join(__dirname, "..");
const OUT = path.join(ROOT, "web", "dist-public");
const PROJECT = process.env.CF_PAGES_PROJECT || "atlas-xi";
const PROJECT_NAME = /^[a-z0-9][a-z0-9-]{0,57}$/; // Cloudflare Pages naming rules

// Run a package's CLI with Node directly — no shell, so no argument is ever interpolated.
function runBin(pkg, binPath, args, env = {}) {
  const bin = path.join(path.dirname(require.resolve(`${pkg}/package.json`)), binPath);
  const r = spawnSync(process.execPath, [bin, ...args], {
    cwd: ROOT,
    stdio: "inherit",
    env: { ...process.env, ...env },
  });
  if (r.status !== 0) throw new Error(`${pkg} ${args[0]} failed (exit ${r.status ?? r.signal})`);
}

// Headers every public build must ship (see web/public/_headers).
const REQUIRED_HEADERS = [
  "Content-Security-Policy",
  "Strict-Transport-Security",
  "X-Frame-Options",
  "X-Content-Type-Options",
];
// Inline code the strict CSP (script-src/style-src 'self') would block in the browser.
const INLINE_CODE = [
  { re: /<script(?![^>]*\ssrc=)[^>]*>/i, what: "an inline <script>" },
  { re: /<style[\s>]/i, what: "an inline <style>" },
  { re: /\sstyle="/i, what: "a style= attribute" },
  { re: /\son[a-z]+="/i, what: "an inline event handler" },
  { re: /(href|src)="\s*javascript:/i, what: "a javascript: URL" },
];

// Throw unless `dir` is a complete, safe public build: a home page, the security headers,
// no player photo (or reference to one), and no inline code that would break — or need
// loosening — the CSP. Returns the number of files to upload.
function checkPublicBuild(dir) {
  if (!fs.existsSync(path.join(dir, "index.html"))) {
    throw new Error(`No index.html in ${dir} — the build did not produce a site`);
  }
  const headersFile = path.join(dir, "_headers");
  const headers = fs.existsSync(headersFile) ? fs.readFileSync(headersFile, "utf8") : "";
  const missing = REQUIRED_HEADERS.filter((h) => !headers.includes(`${h}:`));
  if (missing.length) throw new Error(`Refusing to publish: _headers lacks ${missing.join(", ")}`);

  const files = fs.readdirSync(dir, { recursive: true }).map(String);
  const photos = files.filter((f) => /^players[\\/]/.test(f));
  if (photos.length) throw new Error(`Refusing to publish: ${photos.length} player photos found`);
  for (const f of files.filter((name) => name.endsWith(".html"))) {
    const html = fs.readFileSync(path.join(dir, f), "utf8");
    if (html.includes("/players/")) {
      throw new Error(`Refusing to publish: ${f} references a player photo`);
    }
    const inline = INLINE_CODE.find(({ re }) => re.test(html));
    if (inline) throw new Error(`Refusing to publish: ${f} has ${inline.what} (blocked by CSP)`);
  }
  return files.filter((f) => fs.statSync(path.join(dir, f)).isFile()).length;
}

function deploy({ dryRun = false } = {}) {
  if (!PROJECT_NAME.test(PROJECT)) throw new Error(`Invalid CF_PAGES_PROJECT "${PROJECT}"`);
  console.log("[deploy] building the public site (no photos)…");
  runBin("astro", "bin/astro.mjs", ["build", "--root", "web"], { ATLAS_PUBLIC: "1" });
  fs.rmSync(path.join(OUT, "players"), { recursive: true, force: true }); // copied from public/
  const count = checkPublicBuild(OUT);
  if (dryRun) {
    console.log(`[deploy] dry run: ${count} files verified in ${OUT}; nothing uploaded`);
    return;
  }

  console.log(`[deploy] uploading ${count} files to Cloudflare Pages project "${PROJECT}"…`);
  runBin(
    "wrangler",
    "bin/wrangler.js",
    ["pages", "deploy", OUT, "--project-name", PROJECT, "--branch", "main", "--commit-dirty=true"],
    { WRANGLER_SEND_METRICS: "false" },
  );
  console.log("[deploy] done ✅");
}

module.exports = { checkPublicBuild };

if (require.main === module) {
  try {
    deploy({ dryRun: process.argv.includes("--dry-run") });
  } catch (err) {
    console.error(`[deploy] ✋ ${err.message}`);
    process.exit(1);
  }
}
