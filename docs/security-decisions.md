# Security decisions

## 2026-11-30 — Data isolation hardening and integer-cents money (STD-56 draft)

**Status:** draft for review. Migration 002 is written and tested against an embedded in-memory Postgres only. It has not been applied to any deployed database. Applying it to a production database needs Dale's explicit yes.

### What changed
- **Tenant table and keys.** New `ot_orgs` table. `org_id` on all four business tables now references it.
- **Composite tenant-safe foreign keys.** Parents carry `UNIQUE (org_id, id)` (sections: `UNIQUE (org_id, event_id, section_code)`). Children reference `(org_id, parent_id)`, so a row cannot point at another tenant's row. Tickets now also have a real foreign key to their seat section.
- **Row level security.** `ENABLE` and `FORCE ROW LEVEL SECURITY` on `ot_orgs` and the four business tables, with an `ot_tenant_isolation` policy (`USING` and `WITH CHECK`) keyed on `current_setting('app.org_id', true)`. An unset or blank setting matches no rows. `server/src/lib/db.js` (`withTenant`) sets it with `set_config(..., true)` inside a transaction. The application must connect as a non-superuser role without `BYPASSRLS`; migrations do not create roles.
- **Delete behaviour.** Tickets and waitlist returns reference their event, section and ticket with `ON DELETE RESTRICT`. Sections still follow their event.
- **Indexes** on `org_id` (leading column) for each business table.
- **Integer-cents money.** All money columns were already integer cents. They are widened to `BIGINT` with non-negative checks and a `tax_rate_bps` range check; the existing face-value cap check is unchanged. No dollar-valued columns existed, so no value conversion was needed.
- **Backfill (deterministic).** The default tenant `org-open-tickets-commons` is always created. Every distinct non-blank `org_id` already stored is registered as a tenant under its existing value. Blank `org_id` values are assigned to the default tenant. All data changes run before RLS is enabled.
- **App-layer guard.** Runtime state now lives in `server/src/lib/tenantStore.js`; routes can only reach rows through `store.scope(orgId)`, which stamps `org_id` on writes and refuses references across tenants. Unknown ids return 404.
- **Input validation.** zod `.strict()` schemas (`server/src/lib/schemas.js`) on event creation, ticket mint, TOTP, scan verification, transfer and the `/api/mcp` POST body. Unknown keys, including any tenant field, are rejected with 400.

### Tenant source of truth
The tenant is derived server-side only: the `org_id` claim of a verified HS256 bearer token (`OPEN_TICKETS_JWT_SECRET`). It is never read from the request body or query string. When no secret is configured, the app runs in single-tenant mode: requests without credentials use the default tenant, and any bearer token is refused.

### Migration safety
- Files: `migrations/002_tenant_isolation_and_cents.up.sql` and `.down.sql`. Both touch only `ot_`-prefixed objects (a test enforces this), so they are safe in a database shared with other apps. No roles, schemas or extensions are created.
- Runner: `npm run migrate` (`scripts/migrate.js`). It refuses to run whenever `CI` is set (any value), before a database client is constructed or connected, and also without `--yes-i-have-dales-approval` or `MIGRATE_CONFIRM=yes`, reads its target only from `MIGRATE_DATABASE_URL` (an ambient `DATABASE_URL` is ignored), records versions in `ot_schema_migrations`, and is never called at boot, in the build or in CI.
- The down migration restores the previous shape; narrowing `BIGINT` back to `INTEGER` fails loudly if a stored value no longer fits.
- If existing tickets reference a section code that has no section row, adding the section foreign key fails and the migration rolls back; fix the data first.

### Remaining follow-ups
- Persistence layer: the app still keeps events, tickets and journals in memory. Wire a database through `withTenant`, align the seed shape with the SQL columns, and run migrations as part of a reviewed deploy step.
- Persist double-entry journals through the shared books module and take the tenant from the shared tenants module.
- In multi-tenant deployments, set `OPEN_TICKETS_JWT_SECRET`; decide which public read routes (manifest, health) stay unauthenticated.
- Strict schemas for the remaining POST routes that do not touch tenant data (`/api/checkout/compare`, `/api/sustainability/model`).
- Review the ticket list response shape.
- Existing source and docs contain third-party brand names in comparison copy; remove them in a separate change.

### Not fixed
- **Money arithmetic in comparison and event-creation helpers.** Some rate multiplications use `Math.round` on floating-point products (for example the event-creation tier prices and the checkout comparison). The independent review reported no money defects, and this pass was limited to its findings, so these were left unchanged. Moving them to BigInt/decimal-string arithmetic with half-away-from-zero rounding is a separate change.
- **Boot-time migration status check.** The server does not run migrations or DDL at boot and has no database connection yet, so there was nothing to change. When persistence is added, the boot check must be read-only and point to `npm run migrate`.
- **`/api/mcp` reads the default tenant.** The route returns only an aggregate count for the default tenant and takes no tenant input; it is not a cross-tenant read, but it should be revisited when public read routes are decided.
