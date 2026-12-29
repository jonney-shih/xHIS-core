import { readApprovalPolicyFile } from './approvalPolicy.js';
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

  const { postgres, devIdentities, approvalPolicyFile } = config.value;

  // Read before anything connects or listens: an unreadable or malformed
  // policy must stop the process, never fall back to a more permissive one.
  const loaded = approvalPolicyFile !== undefined ? readApprovalPolicyFile(approvalPolicyFile) : undefined;
  if (loaded !== undefined && !loaded.ok) {
    process.stderr.write(`invalid approval policy:\n${loaded.error.map((issue) => `  - ${issue}`).join('\n')}\n`);
    process.exitCode = 1;
    return;
  }
  const approvalPolicy = loaded?.value;
  if (approvalPolicy !== undefined) {
    process.stderr.write(`approval policy '${approvalPolicy.version}' (approved by ${approvalPolicy.approvedBy}, ${approvalPolicy.approvedAt})\n`);
  } else {
    process.stderr.write('warning: no XHIS_API_APPROVAL_POLICY_FILE; using the built-in EXAMPLE policy, which is NOT a clinical decision\n');
  }

  let services;
  if (postgres) {
    if (approvalPolicy === undefined) {
      // Unreachable: loadConfig rejects postgres without a policy file.
      throw new Error('a Postgres deployment requires an approval policy');
    }
    services = await createPostgresServices({ ...postgres, identities: devIdentities, approvalPolicy });
  } else {
    services = createInMemoryServices(devIdentities, approvalPolicy);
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
