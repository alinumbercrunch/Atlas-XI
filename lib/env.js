// Numeric settings from environment variables, validated: a typo like LIMIT=abc must
// fail loudly at startup, not turn into NaN deep inside a run.
function envNumber(name, fallback, { env = process.env } = {}) {
  const raw = env[name];
  if (raw == null || raw === "") return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) {
    throw new Error(`Invalid ${name}="${raw}" — expected a non-negative number`);
  }
  return n;
}

module.exports = { envNumber };
