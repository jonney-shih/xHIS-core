import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { EXAMPLE_POLICY_VERSION, parseApprovalPolicyDocument, readApprovalPolicyFile } from '../src/approvalPolicy.js';

const valid = {
  version: '2026-07 rev 1',
  approvedBy: 'Medical Executive Committee, minute 114',
  approvedAt: '2026-07-01T09:00:00.000Z',
  policy: {
    auto: [],
    'review-required': ['physician'],
    'approval-required': ['physician', 'attending'],
  },
};

function withPolicy(policy: unknown) {
  return { ...valid, policy };
}

describe('parseApprovalPolicyDocument', () => {
  it('accepts a complete document and returns the policy with its governance facts', () => {
    expect(parseApprovalPolicyDocument(valid)).toEqual({
      ok: true,
      value: {
        policy: { auto: [], 'review-required': ['physician'], 'approval-required': ['physician', 'attending'] },
        version: '2026-07 rev 1',
        approvedBy: 'Medical Executive Committee, minute 114',
        approvedAt: '2026-07-01T09:00:00.000Z',
      },
    });
  });

  it('treats an explicit empty tier as "no role" (a decision), not as an error', () => {
    const result = parseApprovalPolicyDocument(withPolicy({ auto: [], 'review-required': [], 'approval-required': [] }));
    expect(result.ok).toBe(true);
  });

  it.each([
    ['null', null],
    ['an array', []],
    ['a string', 'policy'],
    ['a number', 7],
    ['undefined', undefined],
  ])('rejects %s as the document', (_label, input) => {
    expect(parseApprovalPolicyDocument(input).ok).toBe(false);
  });

  describe('omitted facts are errors, never defaults', () => {
    it.each(['version', 'approvedBy', 'approvedAt', 'policy'] as const)('missing %s', (key) => {
      const { [key]: _omitted, ...rest } = valid;
      const result = parseApprovalPolicyDocument(rest);
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).toContain(key);
    });

    it.each(['auto', 'review-required', 'approval-required'] as const)('missing tier %s (an oversight is not a decision)', (tier) => {
      const { [tier]: _omitted, ...rest } = valid.policy;
      const result = parseApprovalPolicyDocument(withPolicy(rest));
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).toContain(tier);
    });

    it.each(['', '   '])("blank version/approver '%s'", (blank) => {
      expect(parseApprovalPolicyDocument({ ...valid, version: blank }).ok).toBe(false);
      expect(parseApprovalPolicyDocument({ ...valid, approvedBy: blank }).ok).toBe(false);
    });
  });

  describe('typos and stray content are errors, not silently ignored', () => {
    it('an unknown top-level key', () => {
      const result = parseApprovalPolicyDocument({ ...valid, aprovedBy: 'x' });
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).toContain('aprovedBy');
    });

    it('a misspelled tier (which would otherwise leave the real tier missing, or worse, ignored)', () => {
      const result = parseApprovalPolicyDocument(withPolicy({ ...valid.policy, 'approval-requred': ['physician'] }));
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).toContain('approval-requred');
    });

    it('a duplicate role within a tier', () => {
      const result = parseApprovalPolicyDocument(withPolicy({ ...valid.policy, 'review-required': ['physician', 'physician'] }));
      expect(result.ok).toBe(false);
      expect(JSON.stringify(result)).toContain('more than once');
    });

    it.each([[''], [' physician'], ['physician '], [7], [null], [['physician']]])('an invalid role name %j', (role) => {
      const result = parseApprovalPolicyDocument(withPolicy({ ...valid.policy, auto: [role] }));
      expect(result.ok).toBe(false);
    });

    it('a tier that is not an array (a bare string would be iterated per character by careless code)', () => {
      const result = parseApprovalPolicyDocument(withPolicy({ ...valid.policy, 'review-required': 'physician' }));
      expect(result.ok).toBe(false);
    });
  });

  describe('approvedAt must be a real instant', () => {
    it.each(['yesterday', '2026-07-01', '2026-13-45T00:00:00Z', '2026-07-01 09:00:00', '']) ("rejects '%s'", (value) => {
      expect(parseApprovalPolicyDocument({ ...valid, approvedAt: value }).ok).toBe(false);
    });

    it.each(['2026-07-01T09:00:00Z', '2026-07-01T09:00:00.123Z', '2026-07-01T17:00:00+08:00'])("accepts '%s'", (value) => {
      expect(parseApprovalPolicyDocument({ ...valid, approvedAt: value }).ok).toBe(true);
    });
  });

  it('refuses the version that marks the built-in placeholder, so a copy of the example cannot pass as approved', () => {
    const result = parseApprovalPolicyDocument({ ...valid, version: EXAMPLE_POLICY_VERSION });
    expect(result.ok).toBe(false);
  });

  it('reports every problem at once, not only the first', () => {
    const result = parseApprovalPolicyDocument({ version: '', policy: { auto: 'x' }, extra: 1 });
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.length).toBeGreaterThanOrEqual(5);
  });

  it('does not alias the input: mutating the document afterwards cannot change a loaded policy', () => {
    const doc = structuredClone(valid) as typeof valid;
    const result = parseApprovalPolicyDocument(doc);
    (doc.policy['approval-required'] as string[]).push('janitor');
    expect(result.ok && result.value.policy['approval-required']).toEqual(['physician', 'attending']);
  });
});

describe('readApprovalPolicyFile', () => {
  const dir = mkdtempSync(join(tmpdir(), 'xhis-policy-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));

  function file(name: string, content: string): string {
    const path = join(dir, name);
    writeFileSync(path, content);
    return path;
  }

  it('reads and validates a policy file', () => {
    const result = readApprovalPolicyFile(file('ok.json', JSON.stringify(valid)));
    expect(result).toMatchObject({ ok: true, value: { version: '2026-07 rev 1' } });
  });

  it('a missing file is an error that names the path, not a crash and not a default', () => {
    const result = readApprovalPolicyFile(join(dir, 'absent.json'));
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain('absent.json');
  });

  it('a file that is not JSON is an error that does not echo its contents', () => {
    const result = readApprovalPolicyFile(file('bad.json', 'SECRET-CONTENT {not json'));
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).not.toContain('SECRET-CONTENT');
  });

  it('a well-formed JSON file with a bad policy reports the file and the problems', () => {
    const result = readApprovalPolicyFile(file('wrong.json', JSON.stringify({ ...valid, policy: { auto: [] } })));
    expect(result.ok).toBe(false);
    expect(JSON.stringify(result)).toContain('wrong.json');
    expect(JSON.stringify(result)).toContain('review-required');
  });
});
