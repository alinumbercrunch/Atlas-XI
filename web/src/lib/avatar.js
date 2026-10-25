import { existsSync } from "node:fs";
import path from "node:path";

// The photos are SofaScore's images: they're shown on the local site only. The public
// build (ATLAS_PUBLIC=1, see scripts/deploy.js) never references them — initials instead.
const PUBLIC_BUILD = process.env.ATLAS_PUBLIC === "1";

// Return the public URL for a locally-downloaded player photo, or null if we
// don't have it or this is the public build (so the page falls back to initials).
export function playerImage(sofascoreId, { publicBuild = PUBLIC_BUILD } = {}) {
  if (!sofascoreId || publicBuild) return null;
  const file = path.join(process.cwd(), "web", "public", "players", `${sofascoreId}.webp`);
  return existsSync(file) ? `/players/${sofascoreId}.webp` : null;
}

export function initials(name) {
  return (name || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}
