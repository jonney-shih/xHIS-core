#!/usr/bin/env node
// One worker process in the postgres-shell pressure test. Run only via
// postgres-shell-pressure-test.mjs, which forks one of these per
// WORKER_PROCESSES -- a real, separate OS process, not a Promise inside
// the orchestrator's own event loop, specifically because
// docs/DETERMINISTIC_CORE_PATTERN.md's own gap report called out that
// every prior proof of createPostgresShell's OCC mechanism only ever
// used two *sequential* writers in one process. This worker instead
// runs LANES concurrent "lanes," each its own independent
// createPostgresShell instance sharing this process's one pg.Pool --
// real concurrent connection demand against a POOL_MAX deliberately
// smaller than LANES, so the pool's own queuing is exercised too, not
// just the OCC retry path.
//
// Every lane does the exact sanctioned recovery PostgresShellConflictError's
// own doc comment describes: on conflict, re-read and retry against
// current state, never resubmit the stale attempt unchanged.
import { Pool } from 'pg';
import { createPostgresShell, PostgresShellConflictError } from '@xhis/postgres-shell';

const { XHIS_POSTGRES_URL, TENANT_ID, WORKER_ID, LANES, ATTEMPTS_PER_LANE, POOL_MAX } = process.env;

const pool = new Pool({ connectionString: XHIS_POSTGRES_URL, max: Number(POOL_MAX) });

async function runLane(laneId) {
  const shell = createPostgresShell(pool, TENANT_ID);
  let committed = 0;
  let conflicts = 0;

  for (let attempt = 0; attempt < Number(ATTEMPTS_PER_LANE); attempt += 1) {
    for (;;) {
      const latest = (await shell.readLatest()) ?? { count: 0, lastWriter: null };
      const next = { count: latest.count + 1, lastWriter: `${WORKER_ID}:${laneId}` };
      try {
        await shell.commit(next, [{ kind: 'Incremented', workerId: WORKER_ID, laneId, attempt }]);
        committed += 1;
        break;
      } catch (error) {
        if (error instanceof PostgresShellConflictError) {
          conflicts += 1;
          continue;
        }
        throw error;
      }
    }
  }

  return { committed, conflicts };
}

const start = performance.now();
const laneResults = await Promise.all(Array.from({ length: Number(LANES) }, (_, laneId) => runLane(laneId)));
const elapsedMs = performance.now() - start;

const committed = laneResults.reduce((sum, r) => sum + r.committed, 0);
const conflicts = laneResults.reduce((sum, r) => sum + r.conflicts, 0);

await pool.end();

// The orchestrator reads this as the last line of stdout -- nothing
// else on this process may write to stdout after this.
console.log(JSON.stringify({ workerId: WORKER_ID, committed, conflicts, elapsedMs }));
