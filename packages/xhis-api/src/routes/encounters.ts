import type { FastifyInstance } from 'fastify';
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
 * Each read is logged with the actor and the resource -- a stand-in for a
 * real access audit, which patient-data reads will need (undecided: see
 * `docs/GO_LIVE_GAP_ASSESSMENT.md` A5).
 */
export function registerEncounterRoutes(scope: FastifyInstance, services: ApiServices): void {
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
    async (request) => {
      const context = (await services.openShell().readLatest()) ?? EMPTY_OUTPATIENT_CONTEXT;
      const { status, limit, offset } = request.query;
      request.log.info({ event: 'read', actorId: request.actorId, resource: 'encounters' }, 'encounter list read');
      return listEncounters(context, { ...(status !== undefined && { status }), limit, offset });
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
      request.log.info(
        { event: 'read', actorId: request.actorId, resource: 'encounter', encounterId: request.params.id },
        'encounter read',
      );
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
