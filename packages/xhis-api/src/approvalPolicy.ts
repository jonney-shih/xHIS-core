import { readFileSync } from 'node:fs';
import { err, ok, type ApprovalPolicy, type Result } from '@xhis/core';

/**
 * A deployment-supplied approval policy, with the governance facts that
 * make it auditable: which version this is, who signed it off, and when.
 *
 * What goes IN the policy -- which roles may place an order, which may
 * finalize a note -- is a credentialing decision of the institution, not
 * something this code may choose. This module only guarantees the
 * decision arrives well-formed and is traceable.
 */
export interface LoadedApprovalPolicy {
  readonly policy: ApprovalPolicy;
  /** Recorded on every audit record the policy authorizes (or refuses). */
  readonly version: string;
  readonly approvedBy: string;
  readonly approvedAt: string;
}

/** The version string the built-in example policy carries, so an audit
 * record written under it is unmistakably "not a real policy". */
export const EXAMPLE_POLICY_VERSION = 'EXAMPLE-UNAPPROVED';

const TIERS = ['auto', 'review-required', 'approval-required'] as const;
const DOCUMENT_KEYS = ['version', 'approvedBy', 'approvedAt', 'policy'] as const;
const MAX_FIELD_LENGTH = 128;

/**
 * Pure and total: any input, including garbage, yields either a policy
 * or a list of every problem found. Strict on purpose -- a policy that is
 * silently "mostly right" (a misspelled tier, a stray key, a role listed
 * twice) is exactly the kind of mistake that grants or withholds access
 * unnoticed:
 *
 * - all three tiers must be present (an omitted tier is an oversight,
 *   not a decision; an explicit empty list means "nobody", and is legal);
 * - no unknown keys anywhere;
 * - roles are non-empty strings without surrounding whitespace, unique
 *   within a tier;
 * - `version`, `approvedBy` and `approvedAt` are required, and
 *   `approvedAt` must be a real ISO-8601 instant.
 */
export function parseApprovalPolicyDocument(raw: unknown): Result<LoadedApprovalPolicy, readonly string[]> {
  const issues: string[] = [];

  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return err(['the approval policy document must be a JSON object']);
  }
  const document = raw as Record<string, unknown>;

  for (const key of Object.keys(document)) {
    if (!(DOCUMENT_KEYS as readonly string[]).includes(key)) issues.push(`unknown key '${key}'`);
  }

  const version = requiredString(document, 'version', issues);
  const approvedBy = requiredString(document, 'approvedBy', issues);
  const approvedAt = requiredString(document, 'approvedAt', issues);
  if (approvedAt !== undefined && !isIsoInstant(approvedAt)) {
    issues.push("'approvedAt' must be an ISO-8601 instant such as 2026-07-18T00:00:00.000Z");
  }
  if (version === EXAMPLE_POLICY_VERSION) {
    issues.push(`'version' must not be '${EXAMPLE_POLICY_VERSION}': that marks the built-in placeholder`);
  }

  const policy = parsePolicyBody(document['policy'], issues);

  if (issues.length > 0 || version === undefined || approvedBy === undefined || approvedAt === undefined || policy === undefined) {
    return err(issues);
  }
  return ok({ policy, version, approvedBy, approvedAt });
}

function parsePolicyBody(raw: unknown, issues: string[]): ApprovalPolicy | undefined {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    issues.push("'policy' is required and must be an object with the tiers " + TIERS.join(', '));
    return undefined;
  }
  const body = raw as Record<string, unknown>;
  const before = issues.length;

  for (const key of Object.keys(body)) {
    if (!(TIERS as readonly string[]).includes(key)) issues.push(`'policy' has an unknown tier '${key}'`);
  }

  const parsed: Record<string, readonly string[]> = {};
  for (const tier of TIERS) {
    const roles = body[tier];
    if (!Array.isArray(roles)) {
      issues.push(`'policy.${tier}' is required and must be an array of role names (use [] for "no role")`);
      continue;
    }
    const seen = new Set<string>();
    for (const role of roles) {
      if (typeof role !== 'string' || role.length === 0 || role !== role.trim() || role.length > MAX_FIELD_LENGTH) {
        issues.push(`'policy.${tier}' has an invalid role name: roles must be non-empty strings without surrounding whitespace`);
      } else if (seen.has(role)) {
        issues.push(`'policy.${tier}' lists role '${role}' more than once`);
      }
      if (typeof role === 'string') seen.add(role);
    }
    parsed[tier] = [...seen];
  }

  return issues.length === before ? (parsed as ApprovalPolicy) : undefined;
}

function requiredString(document: Record<string, unknown>, key: string, issues: string[]): string | undefined {
  const value = document[key];
  if (typeof value !== 'string' || value.trim().length === 0 || value.length > MAX_FIELD_LENGTH) {
    issues.push(`'${key}' is required and must be a non-empty string of at most ${MAX_FIELD_LENGTH} characters`);
    return undefined;
  }
  return value;
}

function isIsoInstant(value: string): boolean {
  return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:\d{2})$/.test(value) && !Number.isNaN(Date.parse(value));
}

/**
 * The only file read in this module; called once at startup from the
 * composition root. Every failure -- missing file, unreadable, not JSON,
 * malformed policy -- becomes an issue list the caller reports before
 * anything listens: the API never starts on a policy it could not read.
 * The file's contents are never echoed (only issue descriptions are).
 */
export function readApprovalPolicyFile(path: string): Result<LoadedApprovalPolicy, readonly string[]> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return err([`cannot read the approval policy file '${path}'`]);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return err([`the approval policy file '${path}' is not valid JSON`]);
  }
  const parsed = parseApprovalPolicyDocument(raw);
  return parsed.ok ? parsed : err(parsed.error.map((issue) => `${path}: ${issue}`));
}
