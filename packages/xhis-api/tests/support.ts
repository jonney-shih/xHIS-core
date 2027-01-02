import { createInMemoryShell, type Identity } from '@xhis/core';
import type {
  HumanActionAuditRecord,
  OutpatientContext,
  OutpatientEffect,
  OutpatientInstruction,
} from '@xhis/core/clinical';
import { buildApp } from '../src/app.js';
import { signToken } from '../src/auth/token.js';
import { createInMemoryServices, type ApiServices } from '../src/services.js';

export const SECRET = 'test-secret-test-secret-test-secret-0123';
export const NOW = 1_800_000_000;
export const NOW_ISO = new Date(NOW * 1000).toISOString();

export const PHYSICIAN: Identity = { id: 'dr-lin', displayName: 'Dr. Lin', roles: ['physician'] };
export const PHARMACIST: Identity = { id: 'ph-chen', displayName: 'Chen', roles: ['pharmacist'] };
export const NO_ROLES: Identity = { id: 'intern-x', displayName: 'Intern X', roles: [] };

export function tokenFor(actorId: string, exp = NOW + 3600, secret = SECRET): string {
  return signToken(secret, { sub: actorId, exp });
}

export function bearer(actorId: string, exp = NOW + 3600): { authorization: string } {
  return { authorization: `Bearer ${tokenFor(actorId, exp)}` };
}

export function newShell() {
  return createInMemoryShell<
    OutpatientContext,
    OutpatientInstruction,
    OutpatientEffect,
    HumanActionAuditRecord<OutpatientInstruction, OutpatientEffect>
  >();
}

export async function makeApp(
  options: {
    identities?: readonly Identity[];
    context?: OutpatientContext;
    overrides?: Partial<ApiServices>;
    read?: { roles?: readonly string[]; requestsPerMinute?: number };
    clock?: () => Date;
  } = {},
) {
  const shell = newShell();
  const services: ApiServices = {
    ...createInMemoryServices(options.identities ?? [PHYSICIAN, PHARMACIST, NO_ROLES]),
    openShell: () => shell,
    ...options.overrides,
  };
  if (options.context) {
    await shell.commit(options.context, []);
  }
  const app = buildApp({
    services,
    auth: { secret: SECRET },
    clock: options.clock ?? (() => new Date(NOW * 1000)),
    ...(options.read && { read: options.read }),
  });
  return { app, services, shell };
}
