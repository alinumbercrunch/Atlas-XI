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

// Throw unless `dir` is a complete public build: has a home page, and contains no player
// photo nor any page that references one. Returns the number of files to upload.
function checkPublicBuild(dir) {
  if (!fs.existsSync(path.join(dir, "index.html"))) {
    throw new Error(`No index.html in ${dir} — the build did not produce a site`);
  }
  const files = fs.readdirSync(dir, { recursive: true }).map(String);
  const photos = files.filter((f) => /^players[\\/]/.test(f));
  if (photos.length) throw new Error(`Refusing to publish: ${photos.length} player photos found`);
  const referencing = files.filter(
    (f) => f.endsWith(".html") && fs.readFileSync(path.join(dir, f), "utf8").includes("/players/"),
  );
  if (referencing.length) {
    throw new Error(`Refusing to publish: ${referencing[0]} references a player photo`);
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
