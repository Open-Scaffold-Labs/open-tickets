-- 002 up: data isolation hardening and integer-cents money (STD-56 draft)
-- Scope: this app's own tables only (ot_ prefix). No other tables, schemas or roles are touched.
--
-- Backfill rule (deterministic):
--   1. The default tenant 'org-open-tickets-commons' is always created.
--   2. Every distinct non-blank org_id already present in an ot_ table is registered as a tenant
--      under its existing value (rows keep their tenant).
--   3. Rows whose org_id is blank are assigned to the default tenant.
-- All data changes happen before row level security is enabled.

CREATE TABLE IF NOT EXISTS ot_orgs (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO ot_orgs (id, name) VALUES ('org-open-tickets-commons', 'Open Tickets Commons')
  ON CONFLICT (id) DO NOTHING;

UPDATE ot_events SET org_id = 'org-open-tickets-commons' WHERE btrim(org_id) = '';
UPDATE ot_seat_sections SET org_id = 'org-open-tickets-commons' WHERE btrim(org_id) = '';
UPDATE ot_tickets SET org_id = 'org-open-tickets-commons' WHERE btrim(org_id) = '';
UPDATE ot_waitlist_returns SET org_id = 'org-open-tickets-commons' WHERE btrim(org_id) = '';

INSERT INTO ot_orgs (id, name)
  SELECT DISTINCT org_id, org_id FROM (
    SELECT org_id FROM ot_events
    UNION SELECT org_id FROM ot_seat_sections
    UNION SELECT org_id FROM ot_tickets
    UNION SELECT org_id FROM ot_waitlist_returns
  ) existing
  ON CONFLICT (id) DO NOTHING;

-- Money: integer cents widened to BIGINT, with sanity checks.
ALTER TABLE ot_events
  ALTER COLUMN face_value_cents TYPE BIGINT,
  ADD CONSTRAINT ot_events_face_value_cents_nonneg CHECK (face_value_cents >= 0),
  ADD CONSTRAINT ot_events_tax_rate_bps_range CHECK (tax_rate_bps BETWEEN 0 AND 10000);
ALTER TABLE ot_seat_sections
  ALTER COLUMN face_value_cents TYPE BIGINT,
  ADD CONSTRAINT ot_seat_sections_face_value_cents_nonneg CHECK (face_value_cents >= 0),
  ADD CONSTRAINT ot_seat_sections_sold_count_nonneg CHECK (sold_count >= 0);
ALTER TABLE ot_tickets
  ALTER COLUMN original_face_value_cents TYPE BIGINT,
  ALTER COLUMN max_allowed_transfer_cents TYPE BIGINT,
  ADD CONSTRAINT ot_tickets_original_face_value_cents_nonneg CHECK (original_face_value_cents >= 0),
  ADD CONSTRAINT ot_tickets_max_allowed_transfer_cents_nonneg CHECK (max_allowed_transfer_cents >= 0);
ALTER TABLE ot_waitlist_returns
  ALTER COLUMN face_value_cents TYPE BIGINT,
  ALTER COLUMN attempted_price_cents TYPE BIGINT,
  ADD CONSTRAINT ot_waitlist_returns_face_value_cents_nonneg CHECK (face_value_cents >= 0),
  ADD CONSTRAINT ot_waitlist_returns_attempted_price_cents_nonneg CHECK (attempted_price_cents >= 0);

-- Tenant key: org_id references the tenant table on every table.
ALTER TABLE ot_events ADD CONSTRAINT ot_events_org_fk FOREIGN KEY (org_id) REFERENCES ot_orgs(id) ON DELETE RESTRICT;
ALTER TABLE ot_seat_sections ADD CONSTRAINT ot_seat_sections_org_fk FOREIGN KEY (org_id) REFERENCES ot_orgs(id) ON DELETE RESTRICT;
ALTER TABLE ot_tickets ADD CONSTRAINT ot_tickets_org_fk FOREIGN KEY (org_id) REFERENCES ot_orgs(id) ON DELETE RESTRICT;
ALTER TABLE ot_waitlist_returns ADD CONSTRAINT ot_waitlist_returns_org_fk FOREIGN KEY (org_id) REFERENCES ot_orgs(id) ON DELETE RESTRICT;

-- Tenant-safe parent keys.
ALTER TABLE ot_events ADD CONSTRAINT ot_events_org_id_id_key UNIQUE (org_id, id);
ALTER TABLE ot_seat_sections ADD CONSTRAINT ot_seat_sections_org_event_code_key UNIQUE (org_id, event_id, section_code);
ALTER TABLE ot_tickets ADD CONSTRAINT ot_tickets_org_id_id_key UNIQUE (org_id, id);

-- Replace single-column foreign keys with composite tenant-safe ones.
ALTER TABLE ot_seat_sections DROP CONSTRAINT IF EXISTS ot_seat_sections_event_id_fkey;
ALTER TABLE ot_tickets DROP CONSTRAINT IF EXISTS ot_tickets_event_id_fkey;
ALTER TABLE ot_waitlist_returns DROP CONSTRAINT IF EXISTS ot_waitlist_returns_event_id_fkey;
ALTER TABLE ot_waitlist_returns DROP CONSTRAINT IF EXISTS ot_waitlist_returns_ticket_id_fkey;

-- Sections follow their event; issued tickets and transfer history are protected (RESTRICT).
ALTER TABLE ot_seat_sections ADD CONSTRAINT ot_seat_sections_event_fk
  FOREIGN KEY (org_id, event_id) REFERENCES ot_events(org_id, id) ON DELETE CASCADE;
ALTER TABLE ot_tickets ADD CONSTRAINT ot_tickets_event_fk
  FOREIGN KEY (org_id, event_id) REFERENCES ot_events(org_id, id) ON DELETE RESTRICT;
ALTER TABLE ot_tickets ADD CONSTRAINT ot_tickets_section_fk
  FOREIGN KEY (org_id, event_id, section_code) REFERENCES ot_seat_sections(org_id, event_id, section_code) ON DELETE RESTRICT;
ALTER TABLE ot_waitlist_returns ADD CONSTRAINT ot_waitlist_returns_event_fk
  FOREIGN KEY (org_id, event_id) REFERENCES ot_events(org_id, id) ON DELETE RESTRICT;
ALTER TABLE ot_waitlist_returns ADD CONSTRAINT ot_waitlist_returns_ticket_fk
  FOREIGN KEY (org_id, ticket_id) REFERENCES ot_tickets(org_id, id) ON DELETE RESTRICT;

-- Indexes for tenant-scoped access paths.
CREATE INDEX IF NOT EXISTS ot_events_org_idx ON ot_events (org_id);
CREATE INDEX IF NOT EXISTS ot_seat_sections_org_event_idx ON ot_seat_sections (org_id, event_id);
CREATE INDEX IF NOT EXISTS ot_tickets_org_event_idx ON ot_tickets (org_id, event_id);
CREATE INDEX IF NOT EXISTS ot_waitlist_returns_org_event_idx ON ot_waitlist_returns (org_id, event_id);
CREATE INDEX IF NOT EXISTS ot_waitlist_returns_org_ticket_idx ON ot_waitlist_returns (org_id, ticket_id);

-- Row level security keyed on the per-request setting app.org_id (set with set_config(..., true)
-- inside a transaction). An unset or blank setting matches no rows.
ALTER TABLE ot_orgs ENABLE ROW LEVEL SECURITY;
ALTER TABLE ot_orgs FORCE ROW LEVEL SECURITY;
CREATE POLICY ot_tenant_isolation ON ot_orgs
  USING (id = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK (id = NULLIF(current_setting('app.org_id', true), ''));

ALTER TABLE ot_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE ot_events FORCE ROW LEVEL SECURITY;
CREATE POLICY ot_tenant_isolation ON ot_events
  USING (org_id = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), ''));

ALTER TABLE ot_seat_sections ENABLE ROW LEVEL SECURITY;
ALTER TABLE ot_seat_sections FORCE ROW LEVEL SECURITY;
CREATE POLICY ot_tenant_isolation ON ot_seat_sections
  USING (org_id = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), ''));

ALTER TABLE ot_tickets ENABLE ROW LEVEL SECURITY;
ALTER TABLE ot_tickets FORCE ROW LEVEL SECURITY;
CREATE POLICY ot_tenant_isolation ON ot_tickets
  USING (org_id = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), ''));

ALTER TABLE ot_waitlist_returns ENABLE ROW LEVEL SECURITY;
ALTER TABLE ot_waitlist_returns FORCE ROW LEVEL SECURITY;
CREATE POLICY ot_tenant_isolation ON ot_waitlist_returns
  USING (org_id = NULLIF(current_setting('app.org_id', true), ''))
  WITH CHECK (org_id = NULLIF(current_setting('app.org_id', true), ''));
