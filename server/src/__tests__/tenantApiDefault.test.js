'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { resolveTenant, DEFAULT_ORG_ID } = require('../lib/tenantAuth.js');

test('tenant resolution without a signing secret: default tenant, and bearer tokens are refused', () => {
  assert.deepEqual(resolveTenant({ headers: {} }, {}), { orgId: DEFAULT_ORG_ID, source: 'default-tenant' });
  assert.throws(() => resolveTenant({ headers: { authorization: 'Bearer abc' } }, {}), /not accepted/);
});
