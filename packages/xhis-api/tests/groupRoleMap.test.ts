import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { findRoleMismatches, parseGroupRoleMap, readGroupRoleMapFile } from '../src/groupRoleMap.js';

const PHYSICIANS = 'cn=physicians,ou=groups,dc=hospital,dc=local';
const PHARMACISTS = 'cn=pharmacists,ou=groups,dc=hospital,dc=local';

describe('parseGroupRoleMap', () => {
  it('accepts a { group DN: role } object, copying it', () => {
    const raw = { [PHYSICIANS]: 'physician', [PHARMACISTS]: 'pharmacist' };
    const result = parseGroupRoleMap(raw);
    expect(result).toEqual({ ok: true, value: raw });
    if (result.ok) expect(result.value).not.toBe(raw);
  });

  it('lets two groups grant the same role', () => {
    expect(parseGroupRoleMap({ a: 'physician', b: 'physician' }).ok).toBe(true);
  });

  it.each([
    ['null', null],
    ['an array', [PHYSICIANS]],
    ['a string', 'physician'],
    ['a number', 7],
  ])('rejects %s', (_label, raw) => {
    expect(parseGroupRoleMap(raw).ok).toBe(false);
  });

  it('rejects an empty map: it would start a service in which nobody holds any role', () => {
    const result = parseGroupRoleMap({});
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.join(' ')).toMatch(/empty/);
  });

  it.each([
    ['a non-string role', { [PHYSICIANS]: 7 }],
    ['an array of roles (one group grants one role)', { [PHYSICIANS]: ['physician'] }],
    ['a null role', { [PHYSICIANS]: null }],
    ['an empty role', { [PHYSICIANS]: '' }],
    ['a role with surrounding whitespace', { [PHYSICIANS]: ' physician' }],
    ['an over-long role', { [PHYSICIANS]: 'r'.repeat(129) }],
    ['an empty group DN', { '': 'physician' }],
    ['a group DN with surrounding whitespace', { ' cn=x': 'physician' }],
  ])('rejects %s', (_label, raw) => {
    expect(parseGroupRoleMap(raw).ok).toBe(false);
  });

  it('reports every bad entry at once, naming the group but never the offending value', () => {
    const result = parseGroupRoleMap({ [PHYSICIANS]: 'secret role ', [PHARMACISTS]: 42 });
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.error).toHaveLength(2);
      expect(result.error.join(' ')).toContain(PHYSICIANS);
      expect(result.error.join(' ')).not.toContain('secret role');
    }
  });
});

describe('readGroupRoleMapFile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xhis-group-map-'));
  const write = (name: string, content: string): string => {
    const path = join(dir, name);
    writeFileSync(path, content);
    return path;
  };

  it('reads a valid file', () => {
    const path = write('ok.json', JSON.stringify({ [PHYSICIANS]: 'physician' }));
    expect(readGroupRoleMapFile(path)).toEqual({ ok: true, value: { [PHYSICIANS]: 'physician' } });
  });

  it('turns a missing file, bad JSON and a bad map into issues, prefixed with the path and never echoing the content', () => {
    const missing = readGroupRoleMapFile(join(dir, 'nope.json'));
    expect(missing.ok).toBe(false);

    const notJson = readGroupRoleMapFile(write('bad.json', '{ this is not json, password=hunter2'));
    expect(notJson.ok).toBe(false);
    expect(JSON.stringify(notJson)).not.toContain('hunter2');

    const badMap = readGroupRoleMapFile(write('map.json', JSON.stringify({ [PHYSICIANS]: 7 })));
    expect(badMap.ok).toBe(false);
    if (!badMap.ok) expect(badMap.error[0]).toContain('map.json');
  });
});

describe('findRoleMismatches', () => {
  const policy = {
    auto: ['physician', 'pharmacist'],
    'review-required': ['physician'],
    'approval-required': ['physician', 'chief-physician'],
  };

  it('is empty when the two spellings line up', () => {
    const map = { a: 'physician', b: 'pharmacist', c: 'chief-physician' };
    expect(findRoleMismatches(map, policy)).toEqual({ grantedButNeverAuthorized: [], authorizedButNeverGranted: [] });
  });

  it('flags a typo on either side, sorted, each role once', () => {
    const map = { a: 'physican', b: 'pharmacist', c: 'physican', d: 'viewer' };
    expect(findRoleMismatches(map, policy)).toEqual({
      grantedButNeverAuthorized: ['physican', 'viewer'],
      authorizedButNeverGranted: ['chief-physician', 'physician'],
    });
  });

  it('is case-sensitive, because the policy and the identity provider compare roles exactly', () => {
    expect(findRoleMismatches({ a: 'Physician' }, policy).grantedButNeverAuthorized).toEqual(['Physician']);
  });
});
