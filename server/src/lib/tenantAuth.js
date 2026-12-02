'use strict';

const crypto = require('node:crypto');

const DEFAULT_ORG_ID = 'org-open-tickets-commons';
const ORG_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

class AuthError extends Error {
  constructor(message) {
    super(message);
    this.name = 'AuthError';
    this.statusCode = 401;
  }
}

function b64urlDecode(s) {
  return Buffer.from(s, 'base64url');
}

// Verifies an HS256 token and returns its payload. Throws AuthError on any problem.
function verifyHs256Jwt(token, secret, nowMs = Date.now()) {
  const parts = String(token).split('.');
  if (parts.length !== 3) throw new AuthError('Malformed token');
  let header;
  let payload;
  try {
    header = JSON.parse(b64urlDecode(parts[0]).toString('utf8'));
    payload = JSON.parse(b64urlDecode(parts[1]).toString('utf8'));
  } catch {
    throw new AuthError('Malformed token');
  }
  if (!header || header.alg !== 'HS256') throw new AuthError('Unsupported token algorithm');
  const expected = crypto.createHmac('sha256', secret).update(`${parts[0]}.${parts[1]}`).digest();
  const given = b64urlDecode(parts[2]);
  if (given.length !== expected.length || !crypto.timingSafeEqual(given, expected)) {
    throw new AuthError('Invalid token signature');
  }
  if (!payload || typeof payload !== 'object') throw new AuthError('Malformed token');
  if (typeof payload.exp !== 'number' || payload.exp * 1000 <= nowMs) throw new AuthError('Token expired');
  return payload;
}

// The tenant always comes from server-side state: a verified token claim, or (single-tenant mode,
// no signing secret configured, no credentials presented) the deployment's default tenant.
// Nothing in the request body or query string is ever consulted.
function resolveTenant(req, env = process.env) {
  const secret = env.OPEN_TICKETS_JWT_SECRET;
  const authz = (req.headers && req.headers.authorization) || '';
  if (!secret) {
    if (authz) throw new AuthError('Bearer tokens are not accepted: no signing secret configured');
    return { orgId: DEFAULT_ORG_ID, source: 'default-tenant' };
  }
  const m = /^Bearer (.+)$/.exec(authz);
  if (!m) throw new AuthError('Authentication required');
  const payload = verifyHs256Jwt(m[1], secret);
  if (typeof payload.org_id !== 'string' || !ORG_ID_PATTERN.test(payload.org_id)) {
    throw new AuthError('Token has no valid org_id claim');
  }
  return { orgId: payload.org_id, source: 'jwt' };
}

module.exports = { DEFAULT_ORG_ID, AuthError, verifyHs256Jwt, resolveTenant };
