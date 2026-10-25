import { defineConfig } from "astro/config";

// Static site. Frontmatter reads the SQLite DB at build time via better-sqlite3
// (kept external so the native module isn't bundled). fs.allow lets us import the
// shared rating/ code and read ../data from the repo root.
export default defineConfig({
  // The public build (ATLAS_PUBLIC=1, scripts/deploy.js) goes to its own folder so the
  // local site in dist/ — with player photos — is never overwritten by it.
  outDir: process.env.ATLAS_PUBLIC === "1" ? "./dist-public" : "./dist",
  // Styles and scripts ship as files, never inline, so the Content-Security-Policy in
  // public/_headers can be strict ('self' only, no 'unsafe-inline'). Astro inlines
  // scripts smaller than Vite's assetsInlineLimit, hence 0 below.
  build: { inlineStylesheets: "never" },
  i18n: {
    locales: ["en", "fr"],
    defaultLocale: "en",
    routing: { prefixDefaultLocale: false }, // English at /, French at /fr/
  },
  vite: {
    ssr: { external: ["better-sqlite3"] },
    server: { fs: { allow: [".."] } },
    build: { assetsInlineLimit: 0 },
  },
});
