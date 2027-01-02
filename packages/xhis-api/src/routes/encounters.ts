import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ReadAuditEntry } from '../readAudit.js';
import type { ApiServices } from '../services.js';
import { EMPTY_OUTPATIENT_CONTEXT, getEncounterDetail, listEncounters } from '../readModel/encounters.js';
import type { Departments } from '../readModel/fulfilment.js';

const MAX_PAGE_SIZE = 200;
const DEFAULT_PAGE_SIZE = 50;

/**
 * Read-only encounter endpoints (`docs/CPOE_CLIENT_PLAN.md` step 3). Must be
 * registered inside the authenticated scope with the caller gate already
 * applied; these handlers neither authenticate nor choose an actor.
 *
 * Each read is recorded in the read audit (`readAudit.ts`) BEFORE the
 * response is sent; if that write fails the read is refused with 503
 * rather than returning patient data with no trace.
 */
export function registerEncounterRoutes(scope: FastifyInstance, services: ApiServices, clock: () => Date): void {
  scope.get<{ Querystring: { status?: 'checked-in' | 'completed'; limit: number; offset: number } }>(
    '/encounters',
    {
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            status: { type: 'string', enum: ['checked-in', 'completed'] },
            limit: { type: 'integer', minimum: 1, maximum: MAX_PAGE_SIZE, default: DEFAULT_PAGE_SIZE },
            offset: { type: 'integer', minimum: 0, default: 0 },
          },
        },
      },
    },
    async (request, reply) => {
      const context = (await services.openShell().readLatest()) ?? EMPTY_OUTPATIENT_CONTEXT;
      const { status, limit, offset } = request.query;
      const page = listEncounters(context, { ...(status !== undefined && { status }), limit, offset });
      const recorded = await recordRead(request, services, clock, {
        resource: 'encounters',
        patientIds: [...new Set(page.items.map((item) => item.patientId as string))],
      });
      if (!recorded) return reply.status(503).send({ error: { code: 'audit_unavailable' } });
      return page;
    },
  );

  scope.get<{ Params: { id: string } }>(
    '/encounters/:id',
    {
      schema: {
        params: {
          type: 'object',
          properties: { id: { type: 'string', minLength: 1, maxLength: 256 } },
          required: ['id'],
        },
      },
    },
    async (request, reply) => {
      const context = (await services.openShell().readLatest()) ?? EMPTY_OUTPATIENT_CONTEXT;
      // Each department's state is read separately from the encounter's and
      // from each other's. One that cannot be read leaves the encounter
      // served, with only that department's orders "unknown".
      const departments = await readDepartments(services, request.log);
      const viewerId = request.actorId as string;
      const detail = getEncounterDetail(context, request.params.id, viewerId, departments);
      if (!detail) {
        return reply.status(404).send({ error: { code: 'not_found' } });
      }
      const recorded = await recordRead(request, services, clock, {
        resource: 'encounter',
        encounterId: request.params.id,
        patientIds: [detail.encounter.patientId as string],
      });
      if (!recorded) return reply.status(503).send({ error: { code: 'audit_unavailable' } });
      return detail;
    },
  );
}

type Log = FastifyInstance['log'];

async function readDepartments(services: ApiServices, log: Log): Promise<Departments> {
  const attempt = async <T>(department: string, read: () => Promise<T>): Promise<T | undefined> => {
    try {
      return await read();
    } catch (error) {
      log.warn(
        { event: `${department}-read-failed`, error: error instanceof Error ? error.message : 'unknown' },
        `${department} state unavailable; its orders' status reported as unknown`,
      );
      return undefined;
    }
  };
  const [lab, imaging, pharmacy] = await Promise.all([
    attempt('lab', services.readLab),
    attempt('imaging', services.readImaging),
    attempt('pharmacy', services.readPharmacy),
  ]);
  return {
    lab: lab === undefined ? { ok: false } : { ok: true, orders: lab.orders },
    imaging: imaging === undefined ? { ok: false } : { ok: true, studies: imaging.studies },
    pharmacy: pharmacy === undefined ? { ok: false } : { ok: true, prescriptions: pharmacy.prescriptions },
  };
}

/** Records an allowed read. False when it could not be recorded -- the
 * caller must then refuse to return the data. */
async function recordRead(
  request: FastifyRequest,
  services: ApiServices,
  clock: () => Date,
  read: Pick<ReadAuditEntry, 'resource' | 'encounterId' | 'patientIds'>,
): Promise<boolean> {
  try {
    await services.readAudit.record({
      occurredAt: clock().toISOString(),
      actorId: request.actorId as string,
      outcome: 'allowed',
      ...read,
    });
    return true;
  } catch (error) {
    request.log.error({ err: error, resource: read.resource }, 'read audit write failed; refusing to return the data');
    return false;
  }
}
