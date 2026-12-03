'use strict';

const crypto = require('node:crypto');
const { z } = require('zod');

const MIN_TOKEN_LENGTH = 24;
const DEFAULT_ORIGINS = ['https://open-tickets.vercel.app'];
const LOCAL_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

const mcpPostBodySchema = z
  .object({
    tool: z.string().max(200).optional(),
  })
  .strict();

function sha256(value) {
  return crypto.createHash('sha256').update(String(value), 'utf8').digest();
}

function extraOrigins(env = process.env) {
  return String(env.MCP_CORS_ORIGINS || '')
    .split(',')
    .map((s) => s.trim())
    .filter((s) => s && s !== '*');
}

function isAllowedOrigin(origin, env = process.env) {
  if (typeof origin !== 'string' || !origin || origin === '*') return false;
  return (
    DEFAULT_ORIGINS.includes(origin) ||
    LOCAL_ORIGIN_RE.test(origin) ||
    extraOrigins(env).includes(origin)
  );
}

/**
 * Origin check. Returns { ok, origin } where origin is the reflected allowed
 * origin (or null when the request carried no Origin header).
 */
function checkOrigin(req, env = process.env) {
  const origin = req.headers.origin;
  if (origin === undefined) return { ok: true, origin: null };
  if (isAllowedOrigin(origin, env)) return { ok: true, origin };
  return { ok: false, origin: null };
}

function corsHeaders(origin) {
  if (!origin) return {};
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET,POST,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type,Authorization',
    Vary: 'Origin',
  };
}

/** Bearer check from the Authorization header only; fails closed. */
function isAuthorized(req, env = process.env) {
  const expected = env.MCP_TOKEN;
  if (typeof expected !== 'string' || expected.length < MIN_TOKEN_LENGTH) return false;
  const header = req.headers.authorization;
  if (typeof header !== 'string') return false;
  const match = /^Bearer (\S+)$/.exec(header);
  if (!match) return false;
  return crypto.timingSafeEqual(sha256(match[1]), sha256(expected));
}

module.exports = {
  MIN_TOKEN_LENGTH,
  mcpPostBodySchema,
  isAllowedOrigin,
  checkOrigin,
  corsHeaders,
  isAuthorized,
};
