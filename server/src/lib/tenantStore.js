'use strict';

// Central tenant-scoped data access. Every read and write goes through scope(orgId); the backing
// arrays are private to this module, so a route cannot reach another tenant's rows.
// Rules mirror the SQL schema: org_id is always stamped by the scope (never taken from input),
// and a ticket must reference an event and section owned by the same tenant.

class TenantScopeError extends Error {
  constructor(message) {
    super(message);
    this.name = 'TenantScopeError';
    this.statusCode = 400;
  }
}

function createTenantStore({ events = [], tickets = [] } = {}) {
  const eventRows = [];
  const ticketRows = [];
  const journalRows = []; // { orgId, journal }

  function scope(orgId) {
    if (typeof orgId !== 'string' || orgId === '') throw new TenantScopeError('Tenant scope requires an org id');
    const ownEvents = () => eventRows.filter((e) => e.orgId === orgId);
    const ownTickets = () => ticketRows.filter((t) => t.orgId === orgId);

    const api = {
      orgId,
      listEvents: () => ownEvents(),
      getEvent: (id) => ownEvents().find((e) => e.id === id) || null,
      insertEvent(event) {
        const row = { ...event, orgId };
        if (eventRows.some((e) => e.orgId === orgId && e.id === row.id)) {
          throw new TenantScopeError(`Duplicate event id ${row.id}`);
        }
        eventRows.unshift(row);
        return row;
      },
      listTickets: () => ownTickets(),
      getTicket: (id) => ownTickets().find((t) => t.id === id) || null,
      insertTicket(ticket) {
        const event = api.getEvent(ticket.eventId);
        if (!event) throw new TenantScopeError('Ticket must reference an event in the same tenant');
        if (!(event.sections || []).some((s) => s.code === ticket.sectionCode)) {
          throw new TenantScopeError('Ticket must reference a section of its event');
        }
        const row = { ...ticket, orgId };
        ticketRows.unshift(row);
        return row;
      },
      replaceTicket(id, ticket) {
        const idx = ticketRows.findIndex((t) => t.orgId === orgId && t.id === id);
        if (idx < 0) throw new TenantScopeError('Unknown ticket');
        ticketRows[idx] = { ...ticket, id, orgId };
        return ticketRows[idx];
      },
      listJournals: () => journalRows.filter((j) => j.orgId === orgId).map((j) => j.journal),
      insertJournal(journal) {
        journalRows.unshift({ orgId, journal });
        return journal;
      },
    };
    return api;
  }

  // Seeds are loaded through the same stamped path as any other write.
  for (const e of events) scope(e.orgId).insertEvent(e);
  for (const t of tickets) scope(t.orgId).insertTicket(t);

  return { scope };
}

module.exports = { createTenantStore, TenantScopeError };
