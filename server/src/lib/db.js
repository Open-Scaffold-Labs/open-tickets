'use strict';

// Runs `fn(client)` in a transaction with the tenant set for row level security.
// `client` is any connection exposing query(sql, params) (a pooled pg client, for example).
async function withTenant(client, orgId, fn) {
  if (typeof orgId !== 'string' || orgId.trim() === '') {
    throw new Error('withTenant requires a non-empty org id');
  }
  await client.query('BEGIN');
  try {
    await client.query("SELECT set_config('app.org_id', $1, true)", [orgId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  }
}

module.exports = { withTenant };
