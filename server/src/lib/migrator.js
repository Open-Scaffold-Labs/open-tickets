'use strict';

const fs = require('node:fs');
const path = require('node:path');

const MIGRATIONS_TABLE = 'ot_schema_migrations';
const DEFAULT_DIR = path.join(__dirname, '..', '..', '..', 'migrations');

// Files: NNN_name.up.sql / NNN_name.down.sql. The original 001 file has no suffix and counts as its up.
function listMigrations(dir = DEFAULT_DIR) {
  const byVersion = new Map();
  for (const file of fs.readdirSync(dir).sort()) {
    const m = /^(\d{3,})_(.+?)(?:\.(up|down))?\.sql$/.exec(file);
    if (!m) continue;
    const [, version, name, dir_] = m;
    const entry = byVersion.get(version) || { version, name, up: null, down: null };
    if ((dir_ || 'up') === 'up') entry.up = path.join(dir, file);
    else entry.down = path.join(dir, file);
    byVersion.set(version, entry);
  }
  return [...byVersion.values()].sort((a, b) => a.version.localeCompare(b.version));
}

// `db` is any object exposing query(sql, params). Multi-statement files go out in one query() call.
async function ensureMigrationsTable(db) {
  await db.query(
    `CREATE TABLE IF NOT EXISTS ${MIGRATIONS_TABLE} (
       version TEXT PRIMARY KEY,
       name TEXT NOT NULL,
       applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
     )`
  );
}

async function appliedVersions(db) {
  await ensureMigrationsTable(db);
  const res = await db.query(`SELECT version FROM ${MIGRATIONS_TABLE} ORDER BY version`);
  return res.rows.map((r) => r.version);
}

async function inTransaction(db, fn) {
  await db.query('BEGIN');
  try {
    await fn();
    await db.query('COMMIT');
  } catch (err) {
    await db.query('ROLLBACK');
    throw err;
  }
}

async function migrateUp(db, { dir = DEFAULT_DIR, log = () => {} } = {}) {
  const done = new Set(await appliedVersions(db));
  const applied = [];
  for (const m of listMigrations(dir)) {
    if (done.has(m.version) || !m.up) continue;
    log(`up ${m.version}_${m.name}`);
    await inTransaction(db, async () => {
      await db.query(fs.readFileSync(m.up, 'utf8'));
      await db.query(`INSERT INTO ${MIGRATIONS_TABLE} (version, name) VALUES ($1, $2)`, [m.version, m.name]);
    });
    applied.push(m.version);
  }
  return applied;
}

async function migrateDown(db, { dir = DEFAULT_DIR, steps = 1, log = () => {} } = {}) {
  const done = new Set(await appliedVersions(db));
  const targets = listMigrations(dir)
    .filter((m) => done.has(m.version))
    .reverse()
    .slice(0, steps);
  const reverted = [];
  for (const m of targets) {
    if (!m.down) throw new Error(`Migration ${m.version}_${m.name} has no down file`);
    log(`down ${m.version}_${m.name}`);
    await inTransaction(db, async () => {
      await db.query(fs.readFileSync(m.down, 'utf8'));
      await db.query(`DELETE FROM ${MIGRATIONS_TABLE} WHERE version = $1`, [m.version]);
    });
    reverted.push(m.version);
  }
  return reverted;
}

module.exports = { MIGRATIONS_TABLE, listMigrations, migrateUp, migrateDown, appliedVersions };
