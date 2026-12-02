'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const crypto = require('node:crypto');
const { spawnSync } = require('node:child_process');
const path = require('node:path');

const SECRET = 'test-signing-secret-not-for-production';
process.env.OPEN_TICKETS_JWT_SECRET = SECRET;
const { handleRequest } = require('../index.js');
const { createTenantStore, TenantScopeError } = require('../lib/tenantStore.js');
const { verifyHs256Jwt } = require('../lib/tenantAuth.js');
const { isConfirmed, isCiEnvironment } = require('../../../scripts/migrate.js');

function sign(payload, secret = SECRET) {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const head = b({ alg: 'HS256', typ: 'JWT' });
  const body = b(payload);
  const sig = crypto.createHmac('sha256', secret).update(`${head}.${body}`).digest('base64url');
  return `${head}.${body}.${sig}`;
}
const token = (orgId, extra = {}) => sign({ org_id: orgId, exp: Math.floor(Date.now() / 1000) + 600, ...extra });

async function withServer(fn) {
  const server = http.createServer(handleRequest);
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  const call = async (method, p, tok, body) => {
    const res = await fetch(baseUrl + p, {
      method,
      headers: { 'Content-Type': 'application/json', ...(tok ? { Authorization: `Bearer ${tok}` } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };
  try {
    await fn(call);
  } finally {
    server.close();
  }
}

test('tenant scoping: another tenant cannot see, mint against, scan or transfer a tenant\'s rows through the API', async () => {
  await withServer(async (call) => {
    const a = token('org-open-tickets-commons');
    const b = token('org-other');

    const aEvents = await call('GET', '/api/events', a);
    assert.ok(aEvents.body.events.length >= 6);
    const bEvents = await call('GET', '/api/events', b);
    assert.equal(bEvents.body.events.length, 0);

    const bCreated = await call('POST', '/api/events', b, { title: 'B Only Event' });
    assert.equal(bCreated.status, 201);
    assert.equal(bCreated.body.event.orgId, 'org-other');
    const aAfter = await call('GET', '/api/events', a);
    assert.ok(!aAfter.body.events.some((e) => e.title === 'B Only Event'));

    const aMint = await call('POST', '/api/tickets/mint', a, { eventId: 'EVT-RED-ROCKS-2026', quantity: 1 });
    assert.equal(aMint.status, 201);
    const ticketId = aMint.body.mintedTickets[0].id;

    const bTickets = await call('GET', '/api/tickets', b);
    assert.deepEqual(bTickets.body.tickets, []);
    assert.deepEqual(bTickets.body.journals, []);

    const crossMint = await call('POST', '/api/tickets/mint', b, { eventId: 'EVT-RED-ROCKS-2026' });
    assert.equal(crossMint.status, 404);
    for (const p of ['/api/tickets/totp', '/api/tickets/verify-scan', '/api/tickets/transfer']) {
      const r = await call('POST', p, b, { ticketId });
      assert.equal(r.status, 404, p);
    }
    const intact = await call('GET', '/api/tickets', a);
    assert.equal(intact.body.tickets.find((t) => t.id === ticketId).status, 'ACTIVE');
  });
});

test('tenant scoping: tenant comes from the verified token only', async () => {
  await withServer(async (call) => {
    assert.equal((await call('GET', '/api/events')).status, 401);
    assert.equal((await call('GET', '/api/events', token('org-x', { exp: 1 }))).status, 401);
    assert.equal((await call('GET', '/api/events', sign({ org_id: 'org-x', exp: 4102444800 }, 'wrong-secret'))).status, 401);
    assert.equal((await call('GET', '/api/events', sign({ exp: 4102444800 }))).status, 401);
    assert.equal((await call('GET', '/api/events', token('bad org id!'))).status, 401);
    // Naming a tenant in the body or query never changes the scope.
    const body = await call('POST', '/api/events', token('org-q'), { title: 'T', orgId: 'org-open-tickets-commons' });
    assert.equal(body.status, 400);
    const q = await call('GET', '/api/events?orgId=org-open-tickets-commons&org_id=org-open-tickets-commons', token('org-q'));
    assert.deepEqual(q.body.events, []);
  });
});

test('input validation: zod strict rejects unknown keys on every touched write route', async () => {
  await withServer(async (call) => {
    const a = token('org-open-tickets-commons');
    const cases = [
      ['/api/events', { title: 'X', extra: 1 }],
      ['/api/events', { title: 'X', sections: [{ code: 'A', name: 'A', tierType: 'general_admission', faceValueCents: 1, capacity: 1, bogus: true }] }],
      ['/api/tickets/mint', { eventId: 'EVT-RED-ROCKS-2026', extra: 1 }],
      ['/api/tickets/totp', { ticketId: 'TKT-RR-2026-0884', extra: 1 }],
      ['/api/tickets/verify-scan', { ticketId: 'TKT-RR-2026-0884', extra: 1 }],
      ['/api/tickets/transfer', { ticketId: 'TKT-RR-2026-0884', extra: 1 }],
    ];
    for (const [p, body] of cases) {
      const r = await call('POST', p, a, body);
      assert.equal(r.status, 400, `${p} ${JSON.stringify(body).slice(0, 40)}`);
      assert.equal(r.body.error, 'Invalid request body');
    }
    const fractional = await call('POST', '/api/tickets/mint', a, { eventId: 'EVT-RED-ROCKS-2026', faceValueCents: 10.5 });
    assert.equal(fractional.status, 400);
    const valid = await call('POST', '/api/tickets/totp', a, { ticketId: 'TKT-RR-2026-0884' });
    assert.equal(valid.status, 200);
  });
});

test('tenant store: scope stamps org_id and refuses cross-tenant references', () => {
  const store = createTenantStore();
  const a = store.scope('org-a');
  const b = store.scope('org-b');
  const ev = a.insertEvent({ id: 'e1', orgId: 'org-b', sections: [{ code: 'MAIN' }] });
  assert.equal(ev.orgId, 'org-a');
  assert.equal(b.getEvent('e1'), null);
  assert.throws(() => b.insertTicket({ id: 't1', eventId: 'e1', sectionCode: 'MAIN' }), TenantScopeError);
  assert.throws(() => a.insertTicket({ id: 't1', eventId: 'e1', sectionCode: 'NOPE' }), TenantScopeError);
  a.insertTicket({ id: 't1', eventId: 'e1', sectionCode: 'MAIN' });
  assert.throws(() => b.replaceTicket('t1', { eventId: 'e1' }), TenantScopeError);
  assert.throws(() => store.scope(''), TenantScopeError);
});

test('token verification: algorithm none is rejected', () => {
  const b = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const forged = `${b({ alg: 'none' })}.${b({ org_id: 'x', exp: 4102444800 })}.`;
  assert.throws(() => verifyHs256Jwt(forged, SECRET), /algorithm/);
});

test('migration runner refuses to run without explicit confirmation', () => {
  assert.equal(isConfirmed([], {}), false);
  assert.equal(isConfirmed(['up'], { MIGRATE_CONFIRM: 'no' }), false);
  assert.equal(isConfirmed(['--yes-i-have-dales-approval'], {}), true);
  assert.equal(isConfirmed([], { MIGRATE_CONFIRM: 'yes' }), true);
  const env = { PATH: process.env.PATH, MIGRATE_DATABASE_URL: 'postgres://127.0.0.1:1/never' };
  const run = spawnSync(process.execPath, [path.join(__dirname, '..', '..', '..', 'scripts', 'migrate.js')], { env, encoding: 'utf8' });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /Refusing to run/);
  const noUrl = spawnSync(process.execPath, [path.join(__dirname, '..', '..', '..', 'scripts', 'migrate.js'), '--yes-i-have-dales-approval'], {
    env: { PATH: process.env.PATH, DATABASE_URL: 'postgres://127.0.0.1:1/ambient' },
    encoding: 'utf8',
  });
  assert.equal(noUrl.status, 2);
  assert.match(noUrl.stderr, /MIGRATE_DATABASE_URL/);
});

test('migration runner refuses in any CI environment before touching a database client', () => {
  assert.equal(isCiEnvironment({}), false);
  for (const v of ['true', '1', 'false', '']) assert.equal(isCiEnvironment({ CI: v }), true);
  const script = path.join(__dirname, '..', '..', '..', 'scripts', 'migrate.js');
  const run = spawnSync(process.execPath, [script, '--yes-i-have-dales-approval'], {
    env: { PATH: process.env.PATH, CI: 'true', MIGRATE_CONFIRM: 'yes', MIGRATE_DATABASE_URL: 'postgres://127.0.0.1:1/never' },
    encoding: 'utf8',
  });
  assert.equal(run.status, 2);
  assert.match(run.stderr, /CI environment/);
});

test('mcp POST: unknown keys (including tenant fields) are rejected with 400', async () => {
  await withServer(async (call) => {
    const t = token('org-a');
    for (const extra of [{ foo: 1 }, { org_id: 'org-b' }, { orgId: 'org-b' }]) {
      const r = await call('POST', '/api/mcp', t, { tool: 'open_tickets_search_events', ...extra });
      assert.equal(r.status, 400);
    }
    assert.equal((await call('POST', '/api/mcp', t, { tool: 42 })).status, 400);
    const ok = await call('POST', '/api/mcp', t, { tool: 'open_tickets_search_events' });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.tool, 'open_tickets_search_events');
  });
});
