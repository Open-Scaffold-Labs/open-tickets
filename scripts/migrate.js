#!/usr/bin/env node
'use strict';

// Manual migration runner. Never invoked by boot, build, test or CI.
//   MIGRATE_DATABASE_URL=... node scripts/migrate.js [up|down [steps]] --yes-i-have-dales-approval
// An ambient DATABASE_URL is deliberately ignored.

const { migrateUp, migrateDown } = require('../server/src/lib/migrator.js');

function isConfirmed(argv, env) {
  return argv.includes('--yes-i-have-dales-approval') || env.MIGRATE_CONFIRM === 'yes';
}

// Refuses whenever CI is set to any value; refused outright, before a database client is constructed or connected.
function isCiEnvironment(env) {
  return env.CI !== undefined;
}

async function main(argv, env) {
  if (isCiEnvironment(env)) {
    console.error('Refusing to run: migrations are never applied from a CI environment.');
    return 2;
  }
  if (!isConfirmed(argv, env)) {
    console.error(
      'Refusing to run: pass --yes-i-have-dales-approval (or set MIGRATE_CONFIRM=yes) to apply migrations.'
    );
    return 2;
  }
  const url = env.MIGRATE_DATABASE_URL;
  if (!url) {
    console.error('Refusing to run: MIGRATE_DATABASE_URL is not set.');
    return 2;
  }
  const args = argv.filter((a) => !a.startsWith('--'));
  const command = args[0] || 'up';
  if (command !== 'up' && command !== 'down') {
    console.error(`Unknown command "${command}" (expected up or down).`);
    return 2;
  }
  const { Client } = require('pg');
  const client = new Client({ connectionString: url });
  await client.connect();
  try {
    const log = (m) => console.log(m);
    if (command === 'up') await migrateUp(client, { log });
    else await migrateDown(client, { log, steps: Number(args[1]) || 1 });
  } finally {
    await client.end();
  }
  return 0;
}

if (require.main === module) {
  main(process.argv.slice(2), process.env).then(
    (code) => process.exit(code),
    (err) => {
      console.error(`Migration failed: ${err.message}`);
      process.exit(1);
    }
  );
}

module.exports = { isConfirmed, isCiEnvironment, main };
