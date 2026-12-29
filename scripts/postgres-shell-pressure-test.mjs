#!/usr/bin/env node
// A real multi-writer pressure test for @xhis/postgres-shell -- the
// thing docs/DETERMINISTIC_CORE_PATTERN.md's "Resolved: a real,
// multi-writer-safe ImperativeShell" section explicitly flagged as
// still missing: every prior proof of the OCC mechanism used either a
// hand-rolled fake pg.Pool, or (once, manually, against a real
// cluster) two *sequential* writers in one process. This spawns
// WORKER_PROCESSES real, separate OS processes (postgres-shell-
// pressure-worker.mjs), each running LANES_PER_WORKER concurrent
// lanes against a pool capped at POOL_MAX_PER_WORKER (deliberately
// smaller than LANES_PER_WORKER, so the pool's own connection queuing
// gets exercised too) -- all racing to increment the exact same
// counter under the exact same tenant.
//
// Requires XHIS_POSTGRES_URL (a real, reachable Postgres/Supavisor
// connection string) -- this is not gated behind describe.skipIf like
// the vitest integration suite; it refuses to run at all without one,
// since a pressure test against a fake has already been done and
// proves nothing new.
//
// Run with: npm run pressure-test (or directly:
// node scripts/postgres-shell-pressure-test.mjs)
// Tune with: PRESSURE_WORKERS, PRESSURE_LANES_PER_WORKER,
// PRESSURE_ATTEMPTS_PER_LANE, PRESSURE_POOL_MAX_PER_WORKER
//
// Deliberately not part of `npm run test`/`verify` — forking real OS
// processes has a time/flakiness cost CI shouldn't pay on every PR, and
// the always-on correctness proof (real RLS, a real two-connection OCC
// conflict) already lives in the vitest integration suite, which CI does
// run on every PR. This script is for deliberately, manually re-proving
// "no lost updates" under heavier concurrency than that — the same
// on-demand relationship `npm run benchmark` already has to `verify`.

import { fork } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Pool } from 'pg';
import { ensureSchema } from '@xhis/postgres-shell';

const connectionString = process.env.XHIS_POSTGRES_URL;
if (!connectionString) {
  console.error('XHIS_POSTGRES_URL is not set -- this pressure test refuses to run against a fake pool.');
  process.exitCode = 1;
  process.exit();
}

const WORKER_PROCESSES = Number(process.env.PRESSURE_WORKERS ?? 6);
const LANES_PER_WORKER = Number(process.env.PRESSURE_LANES_PER_WORKER ?? 4);
const ATTEMPTS_PER_LANE = Number(process.env.PRESSURE_ATTEMPTS_PER_LANE ?? 10);
const POOL_MAX_PER_WORKER = Number(process.env.PRESSURE_POOL_MAX_PER_WORKER ?? 3);

const workerScript = fileURLToPath(new URL('./postgres-shell-pressure-worker.mjs', import.meta.url));
const tenantId = `pressure-test-${randomUUID()}`;
const expectedTotalCommits = WORKER_PROCESSES * LANES_PER_WORKER * ATTEMPTS_PER_LANE;

console.log(`Tenant: ${tenantId}`);
console.log(
  `${WORKER_PROCESSES} worker processes x ${LANES_PER_WORKER} lanes x ${ATTEMPTS_PER_LANE} attempts ` +
    `= ${expectedTotalCommits} expected successful commits (pool max ${POOL_MAX_PER_WORKER} per worker).`,
);

const adminPool = new Pool({ connectionString });
await ensureSchema(adminPool);

function runWorker(workerId) {
  return new Promise((resolve, reject) => {
    const child = fork(workerScript, [], {
      env: {
        ...process.env,
        TENANT_ID: tenantId,
        WORKER_ID: String(workerId),
        LANES: String(LANES_PER_WORKER),
        ATTEMPTS_PER_LANE: String(ATTEMPTS_PER_LANE),
        POOL_MAX: String(POOL_MAX_PER_WORKER),
      },
      stdio: ['ignore', 'pipe', 'inherit', 'ipc'],
    });

    let stdout = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code !== 0) {
        reject(new Error(`worker ${workerId} exited with code ${code}`));
        return;
      }
      const lastLine = stdout.trim().split('\n').pop();
      resolve(JSON.parse(lastLine));
    });
  });
}

const wallClockStart = performance.now();
const workerResults = await Promise.all(Array.from({ length: WORKER_PROCESSES }, (_, i) => runWorker(i)));
const wallClockMs = performance.now() - wallClockStart;

const totalCommitted = workerResults.reduce((sum, r) => sum + r.committed, 0);
const totalConflicts = workerResults.reduce((sum, r) => sum + r.conflicts, 0);

console.log('\nPer-worker results:');
for (const r of workerResults) {
  console.log(`  worker ${r.workerId}: ${r.committed} committed, ${r.conflicts} conflicts, ${r.elapsedMs.toFixed(0)}ms`);
}

// Independent verification, direct against the database -- not trusting
// the workers' own self-reported counts. Scoped through the identical
// tenant-isolation transaction dance createPostgresShell itself uses
// (see tenantTransaction.ts), so this reads correctly under RLS
// regardless of which role XHIS_POSTGRES_URL connects as.
const client = await adminPool.connect();
let rows;
try {
  await client.query('BEGIN');
  await client.query("SELECT set_config('app.tenant_id', $1, true)", [tenantId]);
  const result = await client.query(
    'SELECT version, context FROM xhis_shell_commits WHERE tenant_id = $1 ORDER BY version',
    [tenantId],
  );
  rows = result.rows;
  await client.query('COMMIT');
} finally {
  client.release();
}

let failures = 0;
function assert(label, condition) {
  console.log(`${condition ? 'PASS' : 'FAIL'} — ${label}`);
  if (!condition) failures += 1;
}

console.log('\nIndependent verification against the database:');
assert(`self-reported commits (${totalCommitted}) match the expected total (${expectedTotalCommits})`, totalCommitted === expectedTotalCommits);
assert(`exactly ${expectedTotalCommits} rows actually exist in xhis_shell_commits for this tenant`, rows.length === expectedTotalCommits);

const versions = rows.map((row) => BigInt(row.version));
const contiguous = versions.every((v, i) => v === BigInt(i + 1));
assert('versions are exactly 1..N with no gaps or duplicates -- no lost updates under real concurrency', contiguous);

const finalContext = rows.length > 0 ? rows[rows.length - 1].context : null;
assert(
  `the final committed count (${finalContext?.count}) equals the total number of commits -- every increment landed exactly once`,
  finalContext?.count === expectedTotalCommits,
);

const commitsPerSecond = (totalCommitted / (wallClockMs / 1000)).toFixed(1);
const conflictRate = ((totalConflicts / (totalCommitted + totalConflicts)) * 100).toFixed(1);

console.log('\n--- Pressure test report ---');
console.log(`Wall clock time:        ${(wallClockMs / 1000).toFixed(2)}s`);
console.log(`Total commits:          ${totalCommitted}`);
console.log(`Total OCC conflicts:    ${totalConflicts} (${conflictRate}% of all attempts -- expected and correctly retried, not an error)`);
console.log(`Throughput:             ${commitsPerSecond} commits/sec across ${WORKER_PROCESSES} real OS processes`);
console.log(`\n${failures === 0 ? 'ALL PASS -- no lost updates under real concurrent multi-process contention' : `${failures} FAILURE(S)`}`);

await adminPool.end();
process.exitCode = failures === 0 ? 0 : 1;
