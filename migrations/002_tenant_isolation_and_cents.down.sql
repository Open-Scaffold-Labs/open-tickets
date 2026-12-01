-- 002 down: restores the 001 shape. The ot_orgs table is dropped; org_id values stay on the rows.
-- Narrowing BIGINT back to INTEGER fails loudly if a stored value exceeds the INTEGER range.

DROP POLICY IF EXISTS ot_tenant_isolation ON ot_waitlist_returns;
DROP POLICY IF EXISTS ot_tenant_isolation ON ot_tickets;
DROP POLICY IF EXISTS ot_tenant_isolation ON ot_seat_sections;
DROP POLICY IF EXISTS ot_tenant_isolation ON ot_events;
DROP POLICY IF EXISTS ot_tenant_isolation ON ot_orgs;
ALTER TABLE ot_waitlist_returns NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ot_waitlist_returns DISABLE ROW LEVEL SECURITY;
ALTER TABLE ot_tickets NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ot_tickets DISABLE ROW LEVEL SECURITY;
ALTER TABLE ot_seat_sections NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ot_seat_sections DISABLE ROW LEVEL SECURITY;
ALTER TABLE ot_events NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ot_events DISABLE ROW LEVEL SECURITY;
ALTER TABLE ot_orgs NO FORCE ROW LEVEL SECURITY;
ALTER TABLE ot_orgs DISABLE ROW LEVEL SECURITY;

DROP INDEX IF EXISTS ot_waitlist_returns_org_ticket_idx;
DROP INDEX IF EXISTS ot_waitlist_returns_org_event_idx;
DROP INDEX IF EXISTS ot_tickets_org_event_idx;
DROP INDEX IF EXISTS ot_seat_sections_org_event_idx;
DROP INDEX IF EXISTS ot_events_org_idx;

ALTER TABLE ot_waitlist_returns DROP CONSTRAINT IF EXISTS ot_waitlist_returns_ticket_fk;
ALTER TABLE ot_waitlist_returns DROP CONSTRAINT IF EXISTS ot_waitlist_returns_event_fk;
ALTER TABLE ot_tickets DROP CONSTRAINT IF EXISTS ot_tickets_section_fk;
ALTER TABLE ot_tickets DROP CONSTRAINT IF EXISTS ot_tickets_event_fk;
ALTER TABLE ot_seat_sections DROP CONSTRAINT IF EXISTS ot_seat_sections_event_fk;

ALTER TABLE ot_tickets DROP CONSTRAINT IF EXISTS ot_tickets_org_id_id_key;
ALTER TABLE ot_seat_sections DROP CONSTRAINT IF EXISTS ot_seat_sections_org_event_code_key;
ALTER TABLE ot_events DROP CONSTRAINT IF EXISTS ot_events_org_id_id_key;

ALTER TABLE ot_waitlist_returns DROP CONSTRAINT IF EXISTS ot_waitlist_returns_org_fk;
ALTER TABLE ot_tickets DROP CONSTRAINT IF EXISTS ot_tickets_org_fk;
ALTER TABLE ot_seat_sections DROP CONSTRAINT IF EXISTS ot_seat_sections_org_fk;
ALTER TABLE ot_events DROP CONSTRAINT IF EXISTS ot_events_org_fk;

-- Original single-column foreign keys (as in 001).
ALTER TABLE ot_seat_sections ADD CONSTRAINT ot_seat_sections_event_id_fkey
  FOREIGN KEY (event_id) REFERENCES ot_events(id) ON DELETE CASCADE;
ALTER TABLE ot_tickets ADD CONSTRAINT ot_tickets_event_id_fkey
  FOREIGN KEY (event_id) REFERENCES ot_events(id) ON DELETE CASCADE;
ALTER TABLE ot_waitlist_returns ADD CONSTRAINT ot_waitlist_returns_event_id_fkey
  FOREIGN KEY (event_id) REFERENCES ot_events(id) ON DELETE CASCADE;
ALTER TABLE ot_waitlist_returns ADD CONSTRAINT ot_waitlist_returns_ticket_id_fkey
  FOREIGN KEY (ticket_id) REFERENCES ot_tickets(id) ON DELETE CASCADE;

ALTER TABLE ot_waitlist_returns
  DROP CONSTRAINT IF EXISTS ot_waitlist_returns_attempted_price_cents_nonneg,
  DROP CONSTRAINT IF EXISTS ot_waitlist_returns_face_value_cents_nonneg,
  ALTER COLUMN attempted_price_cents TYPE INTEGER,
  ALTER COLUMN face_value_cents TYPE INTEGER;
ALTER TABLE ot_tickets
  DROP CONSTRAINT IF EXISTS ot_tickets_max_allowed_transfer_cents_nonneg,
  DROP CONSTRAINT IF EXISTS ot_tickets_original_face_value_cents_nonneg,
  ALTER COLUMN max_allowed_transfer_cents TYPE INTEGER,
  ALTER COLUMN original_face_value_cents TYPE INTEGER;
ALTER TABLE ot_seat_sections
  DROP CONSTRAINT IF EXISTS ot_seat_sections_sold_count_nonneg,
  DROP CONSTRAINT IF EXISTS ot_seat_sections_face_value_cents_nonneg,
  ALTER COLUMN face_value_cents TYPE INTEGER;
ALTER TABLE ot_events
  DROP CONSTRAINT IF EXISTS ot_events_tax_rate_bps_range,
  DROP CONSTRAINT IF EXISTS ot_events_face_value_cents_nonneg,
  ALTER COLUMN face_value_cents TYPE INTEGER;

DROP TABLE IF EXISTS ot_orgs;
