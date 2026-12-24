import type { Identity } from '@xhis/core';
import type { OutpatientContext } from '@xhis/core/clinical';
import { buildApp } from '../src/app.js';
import { signToken } from '../src/auth/token.js';
import { createInMemoryServices } from '../src/services.js';

export const SECRET = 'test-secret-test-secret-test-secret-0123';
export const NOW = 1_800_000_000;

export const PHYSICIAN: Identity = { id: 'dr-lin', displayName: 'Dr. Lin', roles: ['physician'] };
export const NO_ROLES: Identity = { id: 'intern-x', displayName: 'Intern X', roles: [] };

export function tokenFor(actorId: string, exp = NOW + 3600, secret = SECRET): string {
  return signToken(secret, { sub: actorId, exp });
}

export function bearer(actorId: string, exp = NOW + 3600): { authorization: string } {
  return { authorization: `Bearer ${tokenFor(actorId, exp)}` };
}

export async function makeApp(options: { identities?: readonly Identity[]; context?: OutpatientContext } = {}) {
  const services = createInMemoryServices(options.identities ?? [PHYSICIAN, NO_ROLES]);
  if (options.context) {
    await services.outpatientShell.commit(options.context, []);
  }
  const app = buildApp({ services, auth: { secret: SECRET, now: () => NOW } });
  return { app, services };
}
