import { createLdapDirectoryClient } from '@xhis/ldap-identity';
import { EXAMPLE_outpatientApprovalPolicy } from '@xhis/core/clinical';
import { readApprovalPolicyFile } from './approvalPolicy.js';
import { loadConfig } from './config.js';
import { buildApp } from './app.js';
import { findRoleMismatches, readGroupRoleMapFile } from './groupRoleMap.js';
import { createManagedLdapIdentity, describeDirectoryError, type ManagedLdapIdentity } from './ldapIdentity.js';
import { createPostgresServices } from './postgresServices.js';
import { createRelayHealth, type RelayHealth } from './relayHealth.js';
import { startRelayLoop, type RelayLoop } from './relayLoop.js';
import { createDevIdentitySource, createInMemoryServices, type IdentitySource } from './services.js';

/**
 * The only module that reads `process.env` or opens a port, and the
 * composition root: with `XHIS_POSTGRES_URL` it wires the durable
 * `@xhis/postgres-shell`, otherwise an in-memory shell that forgets
 * everything on restart (and says so on stderr). Likewise roles come from
 * the directory when `XHIS_LDAP_URL` is set, otherwise from the DEV-ONLY
 * `XHIS_API_DEV_IDENTITIES`.
 */
async function main(): Promise<void> {
  const config = loadConfig(process.env);
  if (!config.ok) {
    process.stderr.write(`invalid configuration:\n${config.error.map((issue) => `  - ${issue}`).join('\n')}\n`);
    process.exitCode = 1;
    return;
  }

  const { postgres, devIdentities, approvalPolicyFile, ldap } = config.value;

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

  let identity: IdentitySource;
  let managedLdap: ManagedLdapIdentity | undefined;
  if (ldap !== undefined) {
    const groupRoleMap = readGroupRoleMapFile(ldap.groupRoleMapFile);
    if (!groupRoleMap.ok) {
      process.stderr.write(`invalid group-to-role map:\n${groupRoleMap.error.map((issue) => `  - ${issue}`).join('\n')}\n`);
      process.exitCode = 1;
      return;
    }

    // The two role spellings (policy file, group map) are written by
    // different people and meet only by string equality; a typo fails
    // closed and silently, so say what does not line up.
    const mismatches = findRoleMismatches(groupRoleMap.value, approvalPolicy?.policy ?? EXAMPLE_outpatientApprovalPolicy);
    if (mismatches.authorizedButNeverGranted.length > 0) {
      process.stderr.write(`warning: the approval policy lists role(s) no directory group grants, so nobody can hold them: ${mismatches.authorizedButNeverGranted.join(', ')}\n`);
    }
    if (mismatches.grantedButNeverAuthorized.length > 0) {
      process.stderr.write(`note: directory group(s) grant role(s) the approval policy never lists (read-only access only): ${mismatches.grantedButNeverAuthorized.join(', ')}\n`);
    }

    const client = createLdapDirectoryClient({
      url: ldap.url,
      bindDn: ldap.bindDn,
      bindPassword: ldap.bindPassword,
      baseDn: ldap.baseDn,
      ...(ldap.userFilter !== undefined && { userFilter: ldap.userFilter }),
      ...(ldap.idAttribute !== undefined && { idAttribute: ldap.idAttribute }),
      ...(ldap.displayNameAttribute !== undefined && { displayNameAttribute: ldap.displayNameAttribute }),
      ...(ldap.groupAttribute !== undefined && { groupAttribute: ldap.groupAttribute }),
    });
    managedLdap = createManagedLdapIdentity({
      client,
      groupToRole: groupRoleMap.value,
      refreshIntervalMs: ldap.refreshIntervalSeconds * 1000,
      maxCacheAgeMs: ldap.maxCacheAgeSeconds * 1000,
      clock: () => new Date(),
      onRefreshError: (error) => {
        process.stderr.write(
          `warning: directory refresh failed (keeping the previous snapshot until it is ${ldap.maxCacheAgeSeconds}s old): ${describeDirectoryError(error, [ldap.bindPassword])}\n`,
        );
      },
    });
    try {
      // Must succeed once before anything listens: a wrong URL, password or
      // base DN should stop the deployment, not start a service that
      // answers 403 to everyone.
      await managedLdap.start();
    } catch (error) {
      process.stderr.write(`cannot load identities from the directory: ${describeDirectoryError(error, [ldap.bindPassword])}\n`);
      process.exitCode = 1;
      return;
    }
    identity = { provider: managedLdap.provider, ready: managedLdap.ready };
    process.stderr.write(
      `identities: directory (${Object.keys(groupRoleMap.value).length} group mapping(s)); refreshed every ${ldap.refreshIntervalSeconds}s, refused when older than ${ldap.maxCacheAgeSeconds}s\n`,
    );
    if (ldap.allowInsecure) {
      process.stderr.write('warning: XHIS_LDAP_ALLOW_INSECURE is set; the directory bind password travels unencrypted\n');
    }
  } else {
    identity = createDevIdentitySource(devIdentities);
    // loadConfig refuses this together with Postgres, so it is in-memory only.
    process.stderr.write('warning: XHIS_LDAP_URL is not set; roles come from XHIS_API_DEV_IDENTITIES (dev only)\n');
  }

  let services;
  if (postgres) {
    if (approvalPolicy === undefined) {
      // Unreachable: loadConfig rejects postgres without a policy file.
      throw new Error('a Postgres deployment requires an approval policy');
    }
    services = await createPostgresServices({ ...postgres, identity, approvalPolicy });
  } else {
    services = createInMemoryServices(devIdentities, approvalPolicy, identity);
    process.stderr.write('warning: XHIS_POSTGRES_URL is not set; using an in-memory shell, nothing will be saved\n');
  }

  // One loop per department, so one that is slow or failing does not hold up the others.
  const departments = [
    { name: 'lab', run: services.relayToLab },
    { name: 'imaging', run: services.relayToImaging },
    { name: 'pharmacy', run: services.relayToPharmacy },
  ] as const;
  // With delivery off there is nothing to judge, and /readyz says nothing about relays.
  const relayHealth: RelayHealth | undefined =
    config.value.relayIntervalSeconds > 0
      ? createRelayHealth({
          names: departments.map((department) => department.name),
          clock: () => new Date(),
          ...(config.value.relayStaleSeconds > 0 && { staleAfterMs: config.value.relayStaleSeconds * 1000 }),
        })
      : undefined;

  const app = buildApp({
    services,
    auth: { secret: config.value.authSecret },
    ...(relayHealth !== undefined && { relayHealth }),
    read: {
      ...(config.value.readRoles !== undefined && { roles: config.value.readRoles }),
      requestsPerMinute: config.value.readRequestsPerMinute,
    },
    logger: { level: config.value.logLevel },
  });

  const relayLoops: RelayLoop[] = [];
  if (relayHealth !== undefined) {
    for (const { name, run } of departments) {
      relayLoops.push(
        startRelayLoop({
          run,
          intervalMs: config.value.relayIntervalSeconds * 1000,
          isConflict: services.isCommitConflict,
          onOutcome: (outcome) => relayHealth.record(name, outcome),
          onPass: (pass) => {
            app.log.info(
              { event: `${name}-relay`, entries: pass.entries, ordered: pass.ordered, failed: pass.failures.length },
              `${name} relay pass`,
            );
            // Each refused order is skipped, never retried, and shows as "awaiting" forever: say which.
            for (const failure of pass.failures) {
              app.log.error({ event: `${name}-relay-refused`, orderId: failure.orderId, reason: failure.reason }, `the ${name} refused an order`);
            }
          },
          onError: (error) => {
            app.log.error({ event: `${name}-relay-error`, error: error instanceof Error ? error.message : 'unknown' }, `${name} relay pass failed`);
          },
        }),
      );
    }
    process.stderr.write(`department relays (lab, imaging, pharmacy): every ${config.value.relayIntervalSeconds}s\n`);
    process.stderr.write(
      config.value.relayStaleSeconds > 0
        ? `/readyz fails when a relay has had no good pass for ${config.value.relayStaleSeconds}s\n`
        : 'warning: XHIS_API_RELAY_STALE_SECONDS=0; /readyz reports relay lag but never fails because of it\n',
    );
  } else {
    process.stderr.write('warning: XHIS_API_RELAY_INTERVAL_SECONDS=0; orders will not be delivered to the lab, imaging or the pharmacy\n');
  }

  const shutdown = (): void => {
    for (const relayLoop of relayLoops) relayLoop.stop();
    managedLdap?.stop();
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
