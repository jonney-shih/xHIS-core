import { loadConfig } from './config.js';
import { buildApp } from './app.js';
import { createPostgresServices } from './postgresServices.js';
import { createInMemoryServices } from './services.js';

/**
 * The only module that reads `process.env` or opens a port, and the
 * composition root: with `XHIS_POSTGRES_URL` it wires the durable
 * `@xhis/postgres-shell`, otherwise an in-memory shell that forgets
 * everything on restart (and says so on stderr).
 */
async function main(): Promise<void> {
  const config = loadConfig(process.env);
  if (!config.ok) {
    process.stderr.write(`invalid configuration:\n${config.error.map((issue) => `  - ${issue}`).join('\n')}\n`);
    process.exitCode = 1;
    return;
  }

  const { postgres, devIdentities } = config.value;
  const services = postgres
    ? await createPostgresServices({ ...postgres, identities: devIdentities })
    : createInMemoryServices(devIdentities);
  if (!postgres) {
    process.stderr.write('warning: XHIS_POSTGRES_URL is not set; using an in-memory shell, nothing will be saved\n');
  }

  const app = buildApp({
    services,
    auth: { secret: config.value.authSecret },
    logger: { level: config.value.logLevel },
  });

  const shutdown = (): void => {
    void app
      .close()
      .then(() => services.close())
      .then(() => process.exit(0));
  };
  process.once('SIGINT', shutdown);
  process.once('SIGTERM', shutdown);

  await app.listen({ host: config.value.host, port: config.value.port });
}

void main();
