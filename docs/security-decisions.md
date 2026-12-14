# Security decisions

Dated log, newest first.

### MCP-MANIFEST-01: authenticate and restrict CORS on /api/mcp (2026-12-03)

**Confirmed issue.** `GET /api/mcp` returned the MCP tool list with no authentication, and `POST /api/mcp` returned a canned `{ ok: true, tool, result: { events, mandatoryPlatformFeeCents: 0 } }` body, also with no authentication. Both responses carried `Access-Control-Allow-Origin: *` (from `sendJson` and the global OPTIONS handler). Production (`https://open-tickets.vercel.app/api/mcp`) answered GET with 200 and ACAO `*`, with no deploy-level protection (no Vercel SSO wall) in front of it.

**Fix** (`server/src/lib/mcpManifestGuard.js`, wired in `server/src/index.js`; `/api/mcp` only):
- Bearer auth: GET and POST require `Authorization: Bearer <token>`, compared to env `MCP_TOKEN` with a timing-safe compare (sha256 of both sides, then `crypto.timingSafeEqual`). OPTIONS preflight does not require the token.
- Fail closed: if `MCP_TOKEN` is unset, empty, or shorter than 24 characters, every authenticated MCP request returns 401, and the response does not reveal whether a token is configured.
- Cookies, query-string parameters, and body fields are never accepted as the token.
- CORS allowlist on the MCP path only: `https://open-tickets.vercel.app`, `http://localhost` / `http://127.0.0.1` (optional numeric port), plus exact origins from env `MCP_CORS_ORIGINS` (comma-separated; empty entries and `*` ignored). Allowed origins are reflected exactly with `Vary: Origin`. A present but disallowed Origin gets 403 with no ACAO. A request with no Origin is not rejected for origin but still needs the token (GET/POST). OPTIONS from a missing or disallowed origin gets 403.
- Request order: origin check, OPTIONS, auth, method/body. Unsupported methods get 405.
- POST body is validated with a zod `.strict()` schema (optional `tool` string, max 200 chars); unknown fields, oversized values, and non-objects return 400. POST still returns the canned result and does not execute tools.
- Other public routes (`/health`, `/api/events`, `/api/blueprint`, `/.well-known/...`) are unchanged and keep ACAO `*`.

**Configuration.** Env names only: `MCP_TOKEN`, `MCP_CORS_ORIGINS`. No env or credential values were set, rotated, or changed as part of this change; a production `MCP_TOKEN` must be provisioned separately, otherwise `/api/mcp` returns 401 for everyone.

**Tests.** `server/src/__tests__/mcp-manifest-auth.test.js` is an attack harness covering missing/bad/wrong-scheme tokens, unset/short token, cookie and query-string tokens, foreign and allowed origins, preflight, POST validation, and that ACAO is never `*` on the MCP route.

**Approval.** Approved-by Dale (t634s2738); CEO ruling Dec 3. PR only, do not merge: `main` auto-deploys to the Vercel project at https://open-tickets.vercel.app.

## 2026-11-30 — Approval-link merge-guard CI (inlined, read-only)

- **Change:** replace the `openscaffold-core` reusable-workflow caller with a self-contained approval-link merge-guard workflow. The checker logic is inlined from `openscaffold-core` `.github/workflows/approval-link-merge-guard.yml` at `b8ca397b810f302b46c94c2e3596473afc2a409c` (squash-merge of #45), with `auto_deploys` set to true because `open-tickets` `main` auto-deploys to production. This PR is CI and docs only. It does not merge, does not deploy, does not change branch protection, and does not add secrets or write permissions.
- **Why:** production auto-deploys from `main` should fail do-not-merge PRs outright and require a checkable `Approved-by` line before a PR looks mergeable. This repository is public, so GitHub will not let it call the private reusable workflow in `openscaffold-core`; the copy is inlined for that reason. The Approved-by and do-not-merge rules are unchanged from core.
- **Scope:** the workflow requests only `contents: read` and `pull-requests: read` and uses the default `github.token`. The check never itself approves a change. The types include `edited`, `labeled`, and `unlabeled` so an edited body or label change re-runs the check. The check is not marked required in branch protection.
