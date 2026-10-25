const fs = require("fs");
const path = require("path");
const Database = require("better-sqlite3");
const { DETAIL_STATS } = require("./matchStats");

const DEFAULT_DB_PATH = path.join(__dirname, "..", "data", "atlas.sqlite");
const SCHEMA_PATH = path.join(__dirname, "schema.sql");

// Open (creating if needed) a database connection with the right PRAGMAs.
// Pass ":memory:" for tests. Env var ATLAS_DB overrides the default path.
function getDb(dbPath = process.env.ATLAS_DB || DEFAULT_DB_PATH) {
  if (dbPath !== ":memory:") {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  }
  const db = new Database(dbPath);
  db.pragma("journal_mode = WAL");
  db.pragma("foreign_keys = ON");
  return db;
}

// Columns added after v1. CREATE TABLE IF NOT EXISTS won't alter an existing table,
// so these are added (if missing) on every init — fresh and existing DBs converge.
const ADDED_COLUMNS = [
  { table: "player_match_stats", column: "has_detail", type: "INTEGER" }, // see matchStats.js
  ...DETAIL_STATS.map((f) => ({ table: "player_match_stats", column: f.column, type: f.type })),
  { table: "players", column: "stats_checked_at", type: "TEXT" }, // last SofaScore stats pass
];

// DDL can't use bound parameters, so names are interpolated: only plain identifiers
// and known types get through, whatever ends up in ADDED_COLUMNS.
const IDENTIFIER = /^[a-z_][a-z0-9_]*$/;
const COLUMN_TYPES = new Set(["INTEGER", "REAL", "TEXT"]);

function migrate(db, columns = ADDED_COLUMNS) {
  const existing = {};
  for (const { table, column, type } of columns) {
    if (!IDENTIFIER.test(table) || !IDENTIFIER.test(column) || !COLUMN_TYPES.has(type)) {
      throw new Error(`Refusing unsafe migration column: ${table}.${column} ${type}`);
    }
    existing[table] ??= new Set(db.pragma(`table_info(${table})`).map((c) => c.name));
    if (!existing[table].has(column)) {
      db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${type}`);
      existing[table].add(column);
    }
  }
}

// Apply the schema + column migrations (idempotent). Returns the same db for chaining.
function initSchema(db) {
  db.exec(fs.readFileSync(SCHEMA_PATH, "utf8"));
  migrate(db);
  return db;
}

module.exports = { getDb, initSchema, migrate, DEFAULT_DB_PATH, SCHEMA_PATH };
