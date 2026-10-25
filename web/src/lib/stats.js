// Position-specific detailed stats (from SofaScore per-match data, league matches of
// the season). Pure: takes summed columns + minutes, returns display values, so the
// player page and Browse share one definition. Column names = db/matchStats.js.
//   per90: SUM(num) / minutes * 90      pct: SUM(num) / SUM(den)      total: SUM(num)
// `lower` marks stats where less is better (sorting ascending).
export const STAT_DEFS = {
  duels_pct: { kind: "pct", num: "duels_won", den: ["duels_won", "duels_lost"] },
  aerials_pct: { kind: "pct", num: "aerials_won", den: ["aerials_won", "aerials_lost"] },
  tackles_pct: { kind: "pct", num: "tackles_won", den: ["tackles"] },
  tackles90: { kind: "per90", num: "tackles" },
  interceptions90: { kind: "per90", num: "interceptions" },
  clearances90: { kind: "per90", num: "clearances" },
  blocks90: { kind: "per90", num: "blocks" },
  recoveries90: { kind: "per90", num: "recoveries" },
  dribbled_past90: { kind: "per90", num: "dribbled_past", lower: true },
  errors: { kind: "total", num: "errors_to_shot", lower: true },
  pass_pct: { kind: "pct", num: "passes_accurate", den: ["passes"] },
  key_passes90: { kind: "per90", num: "key_passes" },
  long_balls_pct: { kind: "pct", num: "long_balls_accurate", den: ["long_balls"] },
  crosses_pct: { kind: "pct", num: "crosses_accurate", den: ["crosses"] },
  xa90: { kind: "per90", num: "xa" },
  goals90: { kind: "per90", num: "goals" },
  xg90: { kind: "per90", num: "xg" },
  shots90: { kind: "per90", num: "shots" },
  shots_on_target_pct: { kind: "pct", num: "shots_on_target", den: ["shots"] },
  dribbles90: { kind: "per90", num: "dribbles_won" },
  dribbles_pct: { kind: "pct", num: "dribbles_won", den: ["dribbles"] },
  possession_lost90: { kind: "per90", num: "possession_lost", lower: true },
  saves90: { kind: "per90", num: "saves" },
  goals_prevented: { kind: "total", num: "goals_prevented" },
  high_claims90: { kind: "per90", num: "high_claims" },
  punches90: { kind: "per90", num: "punches" },
};

// Which stats matter for each position (taxonomy in queries.js POSITIONS), most
// important first. The first entry is the default Browse sort for that position.
export const POSITION_STATS = {
  GK: ["saves90", "goals_prevented", "high_claims90", "punches90", "pass_pct", "long_balls_pct"],
  CB: [
    "duels_pct",
    "aerials_pct",
    "tackles_pct",
    "interceptions90",
    "clearances90",
    "blocks90",
    "recoveries90",
    "pass_pct",
    "long_balls_pct",
    "errors",
  ],
  FB: [
    "duels_pct",
    "tackles_pct",
    "interceptions90",
    "recoveries90",
    "dribbled_past90",
    "crosses_pct",
    "key_passes90",
    "xa90",
    "pass_pct",
  ],
  DM: [
    "duels_pct",
    "tackles_pct",
    "interceptions90",
    "recoveries90",
    "pass_pct",
    "long_balls_pct",
    "key_passes90",
    "possession_lost90",
  ],
  CM: [
    "pass_pct",
    "key_passes90",
    "xa90",
    "long_balls_pct",
    "duels_pct",
    "recoveries90",
    "dribbles_pct",
    "xg90",
  ],
  AM: [
    "key_passes90",
    "xa90",
    "xg90",
    "shots90",
    "dribbles90",
    "dribbles_pct",
    "pass_pct",
    "possession_lost90",
  ],
  W: [
    "dribbles90",
    "dribbles_pct",
    "key_passes90",
    "xa90",
    "xg90",
    "shots90",
    "crosses_pct",
    "possession_lost90",
  ],
  ST: [
    "goals90",
    "xg90",
    "shots90",
    "shots_on_target_pct",
    "aerials_pct",
    "key_passes90",
    "dribbles_pct",
  ],
};

// Every column a stat reads — what the query layer has to SUM.
export const STAT_COLUMNS = [
  ...new Set(Object.values(STAT_DEFS).flatMap((d) => [d.num, ...(d.den || [])])),
];
// queries.js interpolates these into SQL, so only plain identifiers are allowed.
for (const c of STAT_COLUMNS) {
  if (!/^[a-z_][a-z0-9_]*$/.test(c)) throw new Error(`Unsafe stat column name: ${c}`);
}

// Below this many detailed minutes, per-90 and % figures are too noisy to show.
export const MIN_STAT_MINUTES = 270;
// A success rate needs at least this many attempts to mean anything.
const MIN_ATTEMPTS = 5;

// Compute one stat from summed columns. Returns null when the sample is too thin.
export function statValue(id, sums, minutes) {
  const d = STAT_DEFS[id];
  if (!d || !sums || !(minutes >= MIN_STAT_MINUTES)) return null;
  const n = sums[d.num];
  if (n == null) return null; // never reported (optional stat) — unknown, not 0
  if (d.kind === "per90") return (n / minutes) * 90;
  if (d.kind === "total") return n;
  const den = d.den.reduce((acc, c) => acc + (sums[c] ?? 0), 0);
  return den >= MIN_ATTEMPTS ? n / den : null;
}

// A success-rate stat as raw counts, e.g. dribbles { made: 3, total: 5 }, from one
// match's row or season sums. Null for other kinds or when there's no detailed data.
export function ratioCounts(id, sums) {
  const d = STAT_DEFS[id];
  if (d?.kind !== "pct" || sums?.[d.num] == null) return null;
  return { made: sums[d.num], total: d.den.reduce((acc, c) => acc + (sums[c] ?? 0), 0) };
}

// The position's success-rate stats (the match log shows these as made/total).
export function ratioStats(position) {
  return (POSITION_STATS[position] || []).filter((id) => STAT_DEFS[id].kind === "pct");
}

// All of a position's stats as [{ id, value, kind, lower, counts }] (value may be null;
// counts = season made/total for success-rate stats).
export function positionStats(position, sums, minutes) {
  return (POSITION_STATS[position] || []).map((id) => ({
    id,
    value: statValue(id, sums, minutes),
    kind: STAT_DEFS[id].kind,
    lower: !!STAT_DEFS[id].lower,
    counts: ratioCounts(id, sums),
  }));
}

// "3/5", or "—" without data.
export function formatCounts(counts) {
  return counts ? `${counts.made}/${counts.total}` : "—";
}

// Display string: "43%", "1.8", or "—".
export function formatStat(id, value) {
  if (value == null) return "—";
  const kind = STAT_DEFS[id]?.kind;
  if (kind === "pct") return `${Math.round(value * 100)}%`;
  if (kind === "total") return Number.isInteger(value) ? String(value) : value.toFixed(1);
  return value.toFixed(value >= 10 ? 0 : 2);
}
