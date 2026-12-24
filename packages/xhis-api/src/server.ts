import { loadConfig } from './config.js';
import { buildApp } from './app.js';
import { createInMemoryServices } from './services.js';

/**
 * The only module that reads `process.env` or opens a port. Today it
 * composes the in-memory services, so nothing survives a restart; wiring
 * `@xhis/postgres-shell` here is `docs/CPOE_CLIENT_PLAN.md` step 4.
 */
async function main(): Promise<void> {
  const config = loadConfig(process.env);
  if (!config.ok) {
    process.stderr.write(`invalid configuration:\n${config.error.map((issue) => `  - ${issue}`).join('\n')}\n`);
    process.exitCode = 1;
    return;
  }

  const app = buildApp({
    services: createInMemoryServices(config.value.devIdentities),
    auth: { secret: config.value.authSecret },
    logger: { level: config.value.logLevel },
  });

  const shutdown = (): void => {
    void app.close().then(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  await app.listen({ host: config.value.host, port: config.value.port });
}

void main();
