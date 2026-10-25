import { existsSync } from "node:fs";
import path from "node:path";

// Two photo sources: SofaScore's images (web/public/players/, local site only — not ours
// to republish) and free-licensed Wikimedia Commons photos (web/public/photos/, credited
// on the site). The public build (ATLAS_PUBLIC=1, see scripts/deploy.js) uses only the
// latter; without either, pages fall back to initials.
const PUBLIC_BUILD = process.env.ATLAS_PUBLIC === "1";
// The Commons photos are switched off for now (their quality wasn't good enough), so the
// public site shows initials. ATLAS_FREE_PHOTOS=1 turns them — and their credits — back on.
export const FREE_PHOTOS = process.env.ATLAS_FREE_PHOTOS === "1";

// Photo URL for a player ({ sofascoreId, photoFile }), or null for initials.
export function playerImage(
  { sofascoreId, photoFile } = {},
  { publicBuild = PUBLIC_BUILD, freePhotos = FREE_PHOTOS } = {},
) {
  if (!publicBuild && sofascoreId) {
    const file = path.join(process.cwd(), "web", "public", "players", `${sofascoreId}.webp`);
    if (existsSync(file)) return `/players/${sofascoreId}.webp`;
  }
  return freePhotos && photoFile ? `/photos/${photoFile}` : null;
}

// True when the photo shown is a Commons one, i.e. it needs its attribution line.
export const isFreePhoto = (url) => typeof url === "string" && url.startsWith("/photos/");

export function initials(name) {
  return (name || "")
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w[0])
    .slice(0, 2)
    .join("")
    .toUpperCase();
}
