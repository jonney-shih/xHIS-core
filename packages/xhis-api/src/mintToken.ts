import { signToken } from './auth/token.js';
import { loadConfig } from './config.js';

/**
 * DEV ONLY: mints a stub session token so the API can be exercised by
 * hand (`npm run mint-token --workspace=@xhis/api -- <actorId> [ttlSeconds]`).
 * Reads the same `XHIS_API_AUTH_SECRET` the server does. It exists because
 * there is no login yet; real SSO removes the need for it.
 */
const MAX_TTL_SECONDS = 24 * 60 * 60;

const config = loadConfig(process.env);
const [actorId, rawTtl = '3600'] = process.argv.slice(2);
const ttl = Number(rawTtl);

if (!config.ok) {
  process.stderr.write(`invalid configuration:\n${config.error.map((issue) => `  - ${issue}`).join('\n')}\n`);
  process.exitCode = 1;
} else if (!actorId || !Number.isInteger(ttl) || ttl < 1 || ttl > MAX_TTL_SECONDS) {
  process.stderr.write(`usage: mint-token <actorId> [ttlSeconds 1..${MAX_TTL_SECONDS}]\n`);
  process.exitCode = 1;
} else {
  const exp = Math.floor(Date.now() / 1000) + ttl;
  process.stdout.write(`${signToken(config.value.authSecret, { sub: actorId, exp })}\n`);
}
