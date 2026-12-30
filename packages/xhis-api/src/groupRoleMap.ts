import { readFileSync } from 'node:fs';
import { err, ok, type ApprovalPolicy, type Result } from '@xhis/core';

/**
 * Which directory group grants which role: `{ "<group DN>": "<role>" }`,
 * the shape `@xhis/ldap-identity`'s `GroupToRoleMap` takes.
 *
 * Which group means which role is the institution's decision (it is the
 * other half of the approval policy: the policy names roles, this says who
 * holds them). This module only guarantees the mapping arrives well-formed.
 *
 * A group DN is matched EXACTLY as the directory reports it -- the identity
 * package compares strings, so a DN differing only in letter case or
 * spacing grants nothing. That fails closed (nobody gets the role), but it
 * is also silent, which is why `findRoleMismatches` exists.
 */
export type GroupRoleMap = Readonly<Record<string, string>>;

const MAX_FIELD_LENGTH = 512;
const MAX_ROLE_LENGTH = 128;

export function parseGroupRoleMap(raw: unknown): Result<GroupRoleMap, string[]> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return err(['the group-to-role map must be a JSON object of { "<group DN>": "<role>" }']);
  }

  const issues: string[] = [];
  const map: Record<string, string> = {};
  const entries = Object.entries(raw as Record<string, unknown>);

  if (entries.length === 0) {
    // An empty map would start a service in which nobody holds any role.
    // That is "fail closed" but almost certainly a mistake, so refuse it
    // rather than start something that answers 403 to every request.
    issues.push('the group-to-role map is empty: no directory group would grant any role');
  }

  for (const [groupDn, role] of entries) {
    if (groupDn.length === 0 || groupDn !== groupDn.trim() || groupDn.length > MAX_FIELD_LENGTH) {
      issues.push(`a group DN must be a non-empty string without surrounding whitespace, at most ${MAX_FIELD_LENGTH} characters`);
      continue;
    }
    if (typeof role !== 'string' || role.length === 0 || role !== role.trim() || role.length > MAX_ROLE_LENGTH) {
      // The DN is configuration, not a secret, but a role value of the
      // wrong type could be anything; name the key, never the value.
      issues.push(`the role for group '${groupDn}' must be a non-empty string without surrounding whitespace, at most ${MAX_ROLE_LENGTH} characters`);
      continue;
    }
    map[groupDn] = role;
  }

  return issues.length > 0 ? err(issues) : ok(map);
}

/**
 * The only file read in this module; called once at startup. Every failure
 * becomes an issue list the caller reports before anything listens. The
 * file's contents are never echoed.
 */
export function readGroupRoleMapFile(path: string): Result<GroupRoleMap, string[]> {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch {
    return err([`cannot read the group-to-role map file '${path}'`]);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return err([`the group-to-role map file '${path}' is not valid JSON`]);
  }
  const parsed = parseGroupRoleMap(raw);
  return parsed.ok ? parsed : err(parsed.error.map((issue) => `${path}: ${issue}`));
}

export interface RoleMismatches {
  /** Roles some directory group grants, that no tier of the approval policy
   * lists. Harmless for a read-only role, but also what a typo looks like. */
  readonly grantedButNeverAuthorized: readonly string[];
  /** Roles the approval policy lists, that no directory group grants: the
   * tier is unusable in practice, nobody can ever hold the role. */
  readonly authorizedButNeverGranted: readonly string[];
}

/**
 * The two spellings of a role -- in the policy file and in this map -- are
 * written by different people and joined only by string equality. A typo
 * on either side fails closed and says nothing, so compare them once at
 * startup and let the server print the difference. Advisory by design: a
 * read-only role legitimately appears in no tier.
 */
export function findRoleMismatches(map: GroupRoleMap, policy: ApprovalPolicy): RoleMismatches {
  const granted = new Set(Object.values(map));
  const authorized = new Set(Object.values(policy).flat());
  return {
    grantedButNeverAuthorized: [...granted].filter((role) => !authorized.has(role)).sort(),
    authorizedButNeverGranted: [...authorized].filter((role) => !granted.has(role)).sort(),
  };
}
