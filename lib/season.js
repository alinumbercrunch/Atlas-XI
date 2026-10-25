// The football season Atlas XI ranks, derived from the date so the pipeline rolls
// over on its own (European seasons start in summer; we switch on July 1).
// env SEASON overrides it: a start year ("2025") or SofaScore's short form ("25/26").
const ROLLOVER_MONTH = 6; // 0-based: July

function seasonFromStartYear(startYear) {
  const yy = (n) => String(n % 100).padStart(2, "0");
  return {
    id: `${startYear}-${startYear + 1}`, // seasons.id, e.g. "2026-2027"
    label: `${startYear}/${yy(startYear + 1)}`, // display, e.g. "2026/27"
    short: `${yy(startYear)}/${yy(startYear + 1)}`, // SofaScore season.year, e.g. "26/27"
    startYear,
    // Rollover instant as a unix timestamp (seconds), comparable to SofaScore's.
    startTimestamp: Date.UTC(startYear, ROLLOVER_MONTH, 1) / 1000,
  };
}

function parseSeasonOverride(value) {
  const m = String(value).match(/^(\d{2}|\d{4})(?:\/(\d{2}))?$/);
  const n = m ? Number(m[1]) : NaN;
  const start = n < 100 ? n + 2000 : n;
  // "25/26" must name consecutive years ("25/27" is a typo, not a season).
  if (!m || (m[2] && Number(m[2]) !== (start + 1) % 100)) {
    throw new Error(`Invalid SEASON "${value}" — use a start year (2025) or "25/26"`);
  }
  return start;
}

function currentSeason({ date = new Date(), override = process.env.SEASON } = {}) {
  if (override) return seasonFromStartYear(parseSeasonOverride(override));
  const y = date.getFullYear();
  return seasonFromStartYear(date.getMonth() >= ROLLOVER_MONTH ? y : y - 1);
}

module.exports = { currentSeason, seasonFromStartYear };
