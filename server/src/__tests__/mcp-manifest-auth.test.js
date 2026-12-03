'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { handleRequest } = require('../index.js');

const FAKE_TOKEN = 'test-mcp-token-24chars-okxx';
const GOOD_ORIGIN = 'https://open-tickets.vercel.app';
const EVIL_ORIGIN = 'https://evil.example';

function startTestServer() {
  return new Promise((resolve) => {
    const server = http.createServer(handleRequest);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${addr.port}` });
    });
  });
}

async function withServer(env, fn) {
  const saved = {
    MCP_TOKEN: process.env.MCP_TOKEN,
    MCP_CORS_ORIGINS: process.env.MCP_CORS_ORIGINS,
  };
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const { server, baseUrl } = await startTestServer();
  try {
    await fn(baseUrl);
  } finally {
    server.close();
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
}

const auth = (token = FAKE_TOKEN) => ({ Authorization: `Bearer ${token}` });
const acao = (res) => res.headers.get('access-control-allow-origin');

test('GET /api/mcp without Authorization -> 401', async () => {
  await withServer({ MCP_TOKEN: FAKE_TOKEN }, async (base) => {
    const res = await fetch(`${base}/api/mcp`);
    assert.equal(res.status, 401);
    assert.notEqual(acao(res), '*');
    assert.equal((await res.json()).tools, undefined);
  });
});

test('GET /api/mcp with bad token or wrong scheme -> 401', async () => {
  await withServer({ MCP_TOKEN: FAKE_TOKEN }, async (base) => {
    const bad = await fetch(`${base}/api/mcp`, { headers: auth('wrong-fake-token-24chars-xxxx') });
    assert.equal(bad.status, 401);
    const basic = await fetch(`${base}/api/mcp`, { headers: { Authorization: `Basic ${FAKE_TOKEN}` } });
    assert.equal(basic.status, 401);
    assert.notEqual(acao(bad), '*');
  });
});

test('GET /api/mcp with valid token and no Origin -> 200', async () => {
  await withServer({ MCP_TOKEN: FAKE_TOKEN }, async (base) => {
    const res = await fetch(`${base}/api/mcp`, { headers: auth() });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).protocol, 'mcp/1.0');
    assert.notEqual(acao(res), '*');
  });
});

test('GET with valid token and foreign Origin -> 403, no ACAO', async () => {
  await withServer({ MCP_TOKEN: FAKE_TOKEN }, async (base) => {
    const res = await fetch(`${base}/api/mcp`, { headers: { ...auth(), Origin: EVIL_ORIGIN } });
    assert.equal(res.status, 403);
    assert.notEqual(acao(res), '*');
    assert.notEqual(acao(res), EVIL_ORIGIN);
  });
});

test('GET with valid token and allowed Origin -> 200, ACAO reflects origin', async () => {
  await withServer({ MCP_TOKEN: FAKE_TOKEN }, async (base) => {
    const res = await fetch(`${base}/api/mcp`, { headers: { ...auth(), Origin: GOOD_ORIGIN } });
    assert.equal(res.status, 200);
    assert.equal(acao(res), GOOD_ORIGIN);
    assert.match(res.headers.get('vary') || '', /Origin/i);
  });
});

test('localhost origins and MCP_CORS_ORIGINS extras are allowed; * in env is ignored', async () => {
  await withServer({ MCP_TOKEN: FAKE_TOKEN, MCP_CORS_ORIGINS: ' ,*,https://partner.example' }, async (base) => {
    for (const o of ['http://localhost:3000', 'http://127.0.0.1', 'https://partner.example']) {
      const res = await fetch(`${base}/api/mcp`, { headers: { ...auth(), Origin: o } });
      assert.equal(res.status, 200, o);
      assert.equal(acao(res), o);
    }
    for (const o of ['*', 'http://localhost.evil.example', 'https://localhost']) {
      const res = await fetch(`${base}/api/mcp`, { headers: { ...auth(), Origin: o } });
      assert.equal(res.status, 403, o);
      assert.notEqual(acao(res), '*');
    }
  });
});

test('OPTIONS /api/mcp from allowed origin (no auth) -> 204, ACAO reflected', async () => {
  await withServer({ MCP_TOKEN: FAKE_TOKEN }, async (base) => {
    const res = await fetch(`${base}/api/mcp`, { method: 'OPTIONS', headers: { Origin: GOOD_ORIGIN } });
    assert.equal(res.status, 204);
    assert.equal(acao(res), GOOD_ORIGIN);
    assert.equal(res.headers.get('access-control-allow-methods'), 'GET,POST,OPTIONS');
    assert.equal(res.headers.get('access-control-allow-headers'), 'Content-Type,Authorization');
  });
});

test('OPTIONS /api/mcp from foreign or missing origin -> 403', async () => {
  await withServer({ MCP_TOKEN: FAKE_TOKEN }, async (base) => {
    const evil = await fetch(`${base}/api/mcp`, { method: 'OPTIONS', headers: { Origin: EVIL_ORIGIN } });
    assert.equal(evil.status, 403);
    assert.notEqual(acao(evil), '*');
    assert.notEqual(acao(evil), EVIL_ORIGIN);
    const none = await fetch(`${base}/api/mcp`, { method: 'OPTIONS' });
    assert.equal(none.status, 403);
    assert.notEqual(acao(none), '*');
  });
});

test('fail closed: MCP_TOKEN unset, empty, or short -> 401', async () => {
  for (const configured of [undefined, '', 'short-token']) {
    await withServer({ MCP_TOKEN: configured }, async (base) => {
      const presented = configured || FAKE_TOKEN;
      const res = await fetch(`${base}/api/mcp`, { headers: auth(presented) });
      assert.equal(res.status, 401);
      assert.notEqual(acao(res), '*');
    });
  }
});

test('POST /api/mcp without auth -> 401, not the canned body', async () => {
  await withServer({ MCP_TOKEN: FAKE_TOKEN }, async (base) => {
    const res = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tool: 'open_tickets_search_events' }),
    });
    assert.equal(res.status, 401);
    const body = await res.json();
    assert.notEqual(body.ok, true);
    assert.notEqual(acao(res), '*');
  });
});

test('POST with valid token: unknown field, oversized tool, non-object -> 400', async () => {
  await withServer({ MCP_TOKEN: FAKE_TOKEN }, async (base) => {
    const headers = { ...auth(), 'Content-Type': 'application/json' };
    const cases = [
      JSON.stringify({ tool: 'x', extra: 1 }),
      JSON.stringify({ tool: 'a'.repeat(201) }),
      JSON.stringify({ tool: 42 }),
      JSON.stringify([1, 2]),
      JSON.stringify('str'),
      '{not json',
    ];
    for (const body of cases) {
      const res = await fetch(`${base}/api/mcp`, { method: 'POST', headers, body });
      assert.equal(res.status, 400, body.slice(0, 30));
      assert.notEqual(acao(res), '*');
    }
  });
});

test('POST with valid token and valid body -> 200 canned result', async () => {
  await withServer({ MCP_TOKEN: FAKE_TOKEN }, async (base) => {
    const headers = { ...auth(), 'Content-Type': 'application/json' };
    const res = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers,
      body: JSON.stringify({ tool: 'open_tickets_search_events' }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.ok, true);
    assert.equal(body.tool, 'open_tickets_search_events');
    assert.equal(body.result.mandatoryPlatformFeeCents, 0);
    assert.notEqual(acao(res), '*');

    const empty = await fetch(`${base}/api/mcp`, { method: 'POST', headers, body: '{}' });
    assert.equal(empty.status, 200);
    assert.equal((await empty.json()).tool, 'open_tickets_search_events');
  });
});

test('cookies and query-string tokens are not accepted -> 401', async () => {
  await withServer({ MCP_TOKEN: FAKE_TOKEN }, async (base) => {
    const cookie = await fetch(`${base}/api/mcp`, { headers: { Cookie: `token=${FAKE_TOKEN}; MCP_TOKEN=${FAKE_TOKEN}` } });
    assert.equal(cookie.status, 401);
    const query = await fetch(`${base}/api/mcp?token=${FAKE_TOKEN}&access_token=${FAKE_TOKEN}`);
    assert.equal(query.status, 401);
    const post = await fetch(`${base}/api/mcp`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token: FAKE_TOKEN }),
    });
    assert.equal(post.status, 401);
    for (const r of [cookie, query, post]) assert.notEqual(acao(r), '*');
  });
});

test('unsupported method on /api/mcp (authorized) -> 405; rewritten __path is guarded too', async () => {
  await withServer({ MCP_TOKEN: FAKE_TOKEN }, async (base) => {
    const put = await fetch(`${base}/api/mcp`, { method: 'PUT', headers: auth() });
    assert.equal(put.status, 405);
    const rewritten = await fetch(`${base}/api/index?__path=/api/mcp`);
    assert.equal(rewritten.status, 401);
  });
});

test('non-MCP public routes keep their behavior', async () => {
  await withServer({ MCP_TOKEN: undefined }, async (base) => {
    const res = await fetch(`${base}/health`);
    assert.equal(res.status, 200);
    assert.equal(acao(res), '*');
    const pre = await fetch(`${base}/api/events`, { method: 'OPTIONS' });
    assert.equal(pre.status, 204);
    assert.equal(acao(pre), '*');
  });
});
