'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { migrateUp, migrateDown, listMigrations, appliedVersions } = require('../lib/migrator.js');
const { withTenant } = require('../lib/db.js');

const MIGRATIONS_DIR = path.join(__dirname, '..', '..', '..', 'migrations');
const TENANT_TABLES = ['ot_orgs', 'ot_events', 'ot_seat_sections', 'ot_tickets', 'ot_waitlist_returns'];

// Embedded in-memory Postgres only. Multi-statement text goes through exec().
async function newDb() {
  const pg = new PGlite();
  const db = {
    pg,
    async query(sql, params) {
      if (params) return pg.query(sql, params);
      const results = await pg.exec(sql);
      return results[results.length - 1] || { rows: [] };
    },
  };
  return db;
}

function onlyMigration001(dir) {
  const only = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'ot-mig-'));
  for (const f of fs.readdirSync(dir)) {
    if (f.startsWith('001_')) fs.copyFileSync(path.join(dir, f), path.join(only, f));
  }
  return only;
}

async function snapshot(db) {
  const cols = await db.query(
    `SELECT table_name, column_name, data_type, is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name LIKE 'ot\\_%' AND table_name <> 'ot_schema_migrations'
      ORDER BY 1, 2`
  );
  const cons = await db.query(
    `SELECT conrelid::regclass::text AS tbl, conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE connamespace = 'public'::regnamespace AND conrelid::regclass::text LIKE 'ot\\_%'
        AND conrelid::regclass::text <> 'ot_schema_migrations'
      ORDER BY 1, 2`
  );
  const rls = await db.query(
    `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relkind = 'r' AND relname LIKE 'ot\\_%'
        AND relname <> 'ot_schema_migrations' ORDER BY 1`
  );
  const idx = await db.query(
    `SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND tablename LIKE 'ot\\_%'
        AND tablename <> 'ot_schema_migrations' ORDER BY 1`
  );
  return JSON.stringify({ cols: cols.rows, cons: cons.rows, rls: rls.rows, idx: idx.rows });
}

async function seedTwoTenants(db) {
  await db.query(`INSERT INTO ot_orgs (id, name) VALUES ('org-a','A'), ('org-b','B')`);
  for (const org of ['org-a', 'org-b']) {
    await db.query(
      `INSERT INTO ot_events (id, org_id, slug, title, category, vertical_integration, venue_name, city_state,
         event_date_iso, capacity, face_value_cents) VALUES ($1,$2,'s','T','c','v','venue','city','2026-12-01',100,5000)`,
      [`evt-${org}`, org]
    );
    await db.query(
      `INSERT INTO ot_seat_sections (id, org_id, event_id, section_code, section_name, tier_type, face_value_cents, capacity)
       VALUES ($1,$2,$3,'MAIN','Main','general_admission',5000,100)`,
      [`sec-${org}`, org, `evt-${org}`]
    );
    await db.query(
      `INSERT INTO ot_tickets (id, org_id, event_id, section_code, seat_label, holder_name, holder_passkey_thumbprint,
         ach_humanity_token, original_face_value_cents, max_allowed_transfer_cents, totp_secret_hex, issued_at_iso)
       VALUES ($1,$2,$3,'MAIN','S1','H','p','a',5000,5000,'ab','2026-11-01')`,
      [`tkt-${org}`, org, `evt-${org}`]
    );
  }
}

async function asAppRole(db) {
  await db.query(`CREATE ROLE ot_app_test NOSUPERUSER NOBYPASSRLS`);
  await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ot_app_test`);
}

test('data isolation: migrations apply from empty and enable forced RLS with org indexes', async () => {
  const db = await newDb();
  // A table owned by another app in the same database must be left alone.
  await db.query(`CREATE TABLE other_app_items (id INT PRIMARY KEY, org_id TEXT)`);
  const applied = await migrateUp(db);
  assert.deepEqual(applied, ['001', '002']);
  assert.deepEqual(await appliedVersions(db), ['001', '002']);

  const rls = await db.query(
    `SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class
      WHERE relnamespace = 'public'::regnamespace AND relname = ANY($1)`,
    [TENANT_TABLES]
  );
  assert.equal(rls.rows.length, TENANT_TABLES.length);
  for (const r of rls.rows) {
    assert.equal(r.relrowsecurity, true, `${r.relname} rls enabled`);
    assert.equal(r.relforcerowsecurity, true, `${r.relname} rls forced`);
  }
  const pol = await db.query(`SELECT tablename FROM pg_policies WHERE schemaname = 'public' AND policyname = 'ot_tenant_isolation'`);
  assert.deepEqual(pol.rows.map((r) => r.tablename).sort(), [...TENANT_TABLES].sort());

  const other = await db.query(`SELECT relrowsecurity FROM pg_class WHERE relname = 'other_app_items'`);
  assert.equal(other.rows[0].relrowsecurity, false);
  const otherPol = await db.query(`SELECT 1 FROM pg_policies WHERE tablename = 'other_app_items'`);
  assert.equal(otherPol.rows.length, 0);

  const idx = await db.query(`SELECT indexname FROM pg_indexes WHERE schemaname = 'public' AND indexdef ILIKE '%(org_id%'`);
  assert.ok(idx.rows.length >= 5);
});

test('data isolation: upgrade from the original schema backfills the tenant and keeps cents exact', async () => {
  const db = await newDb();
  await migrateUp(db, { dir: onlyMigration001(MIGRATIONS_DIR) });
  await db.query(
    `INSERT INTO ot_events (id, org_id, slug, title, category, vertical_integration, venue_name, city_state,
       event_date_iso, capacity, face_value_cents, tax_rate_bps) VALUES
       ('e1','org-open-tickets-commons','s','T','c','v','venue','city','2026-12-01',100,8525,825),
       ('e2','','s2','T2','c','v','venue','city','2026-12-01',100,1999,0),
       ('e3','org-legacy','s3','T3','c','v','venue','city','2026-12-01',100,1,0)`
  );
  await migrateUp(db);

  const orgs = await db.query(`SELECT id FROM ot_orgs ORDER BY id`);
  assert.deepEqual(orgs.rows.map((r) => r.id), ['org-legacy', 'org-open-tickets-commons']);
  const ev = await db.query(`SELECT id, org_id, face_value_cents::text AS cents FROM ot_events ORDER BY id`);
  assert.deepEqual(ev.rows, [
    { id: 'e1', org_id: 'org-open-tickets-commons', cents: '8525' },
    { id: 'e2', org_id: 'org-open-tickets-commons', cents: '1999' },
    { id: 'e3', org_id: 'org-legacy', cents: '1' },
  ]);
  const type = await db.query(
    `SELECT data_type FROM information_schema.columns WHERE table_name = 'ot_events' AND column_name = 'face_value_cents'`
  );
  assert.equal(type.rows[0].data_type, 'bigint');
});

test('data isolation: tenant B cannot read, update or delete tenant A rows through RLS (non-superuser role)', async () => {
  const db = await newDb();
  await migrateUp(db);
  await seedTwoTenants(db);
  await asAppRole(db);
  await db.query('SET ROLE ot_app_test');
  try {
    for (const table of TENANT_TABLES.filter((t) => t !== 'ot_waitlist_returns')) {
      const col = table === 'ot_orgs' ? 'id' : 'org_id';
      const seen = await withTenant(db, 'org-b', (c) => c.query(`SELECT ${col} FROM ${table}`));
      assert.deepEqual([...new Set(seen.rows.map((r) => r[col]))], ['org-b'], `${table} read`);
    }
    const upd = await withTenant(db, 'org-b', (c) =>
      c.query(`UPDATE ot_events SET title = 'hijack' WHERE id = 'evt-org-a'`)
    );
    assert.equal(upd.affectedRows, 0);
    const del = await withTenant(db, 'org-b', (c) => c.query(`DELETE FROM ot_tickets WHERE id = 'tkt-org-a'`));
    assert.equal(del.affectedRows, 0);
    await assert.rejects(
      withTenant(db, 'org-b', (c) =>
        c.query(
          `INSERT INTO ot_events (id, org_id, slug, title, category, vertical_integration, venue_name, city_state,
             event_date_iso, capacity, face_value_cents) VALUES ('x','org-a','s','T','c','v','v','c','d',1,1)`
        )
      ),
      /row-level security/
    );
    // No tenant set: nothing is visible.
    const none = await db.query(`SELECT * FROM ot_tickets`);
    assert.equal(none.rows.length, 0);
  } finally {
    await db.query('RESET ROLE');
  }
  const intact = await db.query(`SELECT title FROM ot_events WHERE id = 'evt-org-a'`);
  assert.equal(intact.rows[0].title, 'T');
  assert.equal((await db.query(`SELECT 1 FROM ot_tickets WHERE id = 'tkt-org-a'`)).rows.length, 1);
});

test('data isolation: composite tenant FKs refuse cross-tenant references and issued records are protected', async () => {
  const db = await newDb();
  await migrateUp(db);
  await seedTwoTenants(db);
  const ticketInsert = (org, event, section) =>
    db.query(
      `INSERT INTO ot_tickets (id, org_id, event_id, section_code, seat_label, holder_name, holder_passkey_thumbprint,
         ach_humanity_token, original_face_value_cents, max_allowed_transfer_cents, totp_secret_hex, issued_at_iso)
       VALUES ('x1',$1,$2,$3,'S','H','p','a',1,1,'ab','d')`,
      [org, event, section]
    );
  await assert.rejects(ticketInsert('org-b', 'evt-org-a', 'MAIN'), /foreign key/);
  await assert.rejects(ticketInsert('org-a', 'evt-org-a', 'NOPE'), /foreign key/);
  await assert.rejects(
    db.query(
      `INSERT INTO ot_waitlist_returns (id, org_id, event_id, ticket_id, seller_name, face_value_cents, attempted_price_cents,
         transfer_status, created_at_iso) VALUES ('w1','org-b','evt-org-b','tkt-org-a','s',1,1,'QUEUED_FOR_NEXT_FAN','d')`
    ),
    /foreign key/
  );
  await assert.rejects(
    db.query(`INSERT INTO ot_events (id, org_id, slug, title, category, vertical_integration, venue_name, city_state,
      event_date_iso, capacity, face_value_cents) VALUES ('z','no-such-org','s','T','c','v','v','c','d',1,1)`),
    /foreign key/
  );
  await db.query(
    `INSERT INTO ot_waitlist_returns (id, org_id, event_id, ticket_id, seller_name, face_value_cents, attempted_price_cents,
       transfer_status, created_at_iso) VALUES ('w2','org-a','evt-org-a','tkt-org-a','s',5000,5000,'QUEUED_FOR_NEXT_FAN','d')`
  );
  await assert.rejects(db.query(`DELETE FROM ot_events WHERE id = 'evt-org-a'`), /foreign key|violates/);
  await assert.rejects(db.query(`DELETE FROM ot_tickets WHERE id = 'tkt-org-a'`), /foreign key|violates/);
});

test('integer-cents money: values round-trip exactly and sanity checks hold', async () => {
  const db = await newDb();
  await migrateUp(db);
  await seedTwoTenants(db);
  const big = '9007199254740991';
  await db.query(`UPDATE ot_events SET face_value_cents = ${big} WHERE id = 'evt-org-a'`);
  await db.query(`UPDATE ot_events SET face_value_cents = 8525 WHERE id = 'evt-org-b'`);
  const rows = await db.query(`SELECT id, face_value_cents::text AS c FROM ot_events ORDER BY id`);
  assert.deepEqual(rows.rows.map((r) => r.c), [big, '8525']);
  await assert.rejects(db.query(`UPDATE ot_events SET face_value_cents = -1 WHERE id = 'evt-org-a'`), /check/);
  await assert.rejects(
    db.query(`UPDATE ot_tickets SET max_allowed_transfer_cents = 5001 WHERE id = 'tkt-org-a'`),
    /enforce_face_value_cap/
  );
});

test('data isolation: down migration restores the prior shape and is recorded', async () => {
  const db = await newDb();
  await migrateUp(db, { dir: onlyMigration001(MIGRATIONS_DIR) });
  const before = await snapshot(db);
  await migrateUp(db);
  assert.notEqual(await snapshot(db), before);
  assert.deepEqual(await migrateDown(db), ['002']);
  assert.equal(await snapshot(db), before);
  assert.deepEqual(await appliedVersions(db), ['001']);
  // Re-applying after a down works.
  assert.deepEqual(await migrateUp(db), ['002']);
});

test('data isolation: migration files only touch ot_-prefixed objects', () => {
  const targets = /\b(?:ALTER TABLE|CREATE TABLE(?: IF NOT EXISTS)?|DROP TABLE(?: IF EXISTS)?|INSERT INTO|UPDATE|CREATE (?:UNIQUE )?INDEX(?: IF NOT EXISTS)? \w+ ON|CREATE POLICY \w+ ON|DROP POLICY IF EXISTS \w+ ON)\s+(\w+)/g;
  for (const m of listMigrations(MIGRATIONS_DIR)) {
    for (const file of [m.up, m.down].filter(Boolean)) {
      const sql = fs.readFileSync(file, 'utf8').replace(/--.*$/gm, '');
      for (const hit of sql.matchAll(targets)) {
        assert.match(hit[1], /^ot_/, `${path.basename(file)} touches ${hit[1]}`);
      }
      assert.doesNotMatch(sql, /\b(CREATE|ALTER|DROP)\s+(ROLE|SCHEMA|USER|EXTENSION)\b/i);
    }
  }
});

test('data isolation: withTenant sets the per-request tenant inside a transaction and rolls back on error', async () => {
  const db = await newDb();
  const seen = await withTenant(db, 'org-a', async (c) => (await c.query(`SELECT current_setting('app.org_id', true) AS v`)).rows[0].v);
  assert.equal(seen, 'org-a');
  await assert.rejects(withTenant(db, 'org-a', () => { throw new Error('boom'); }), /boom/);
  const after = await db.query(`SELECT current_setting('app.org_id', true) AS v`);
  assert.ok(!after.rows[0].v);
  await assert.rejects(withTenant(db, '', () => {}), /non-empty/);
});
