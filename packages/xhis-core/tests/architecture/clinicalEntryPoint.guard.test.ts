import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The CI-enforced half of `docs/CPOE_CLIENT_PLAN.md`'s Decision 1b: the
 * clinical domains + `actHuman` are reachable through exactly one extra
 * public entry point, `@xhis/core/clinical` (`src/clinical.ts`), and
 * nothing else widened.
 *
 * Four independent properties:
 *
 * 1. `package.json`'s `exports` map has exactly `.` and `./clinical` --
 *    no wildcard, no deep path ever becomes importable by accident.
 * 2. `src/index.ts` (the domain-agnostic root) never reaches into
 *    `./clinical`, `./instructions/*` or `./human/*` -- the root export
 *    stays usable by a non-clinical domain without dragging clinical
 *    code in (`CLAUDE.md` guardrail 4).
 * 3. `src/clinical.ts` is re-exports only -- no logic, so the seam can
 *    never become a second place domain behavior hides.
 * 4. Only an allow-listed sibling package may import
 *    `@xhis/core/clinical`. Non-clinical siblings (the ops domain, the
 *    Postgres shell, the LDAP provider) have no reason to, and their own
 *    `coreBoundary.guard.test.ts` files already ban every other deep
 *    path.
 */
const CLINICAL_CONSUMERS = ['xhis-api'];

function collectSourceFiles(dir: string): string[] {
  if (!existsSync(dir)) return [];
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      files.push(...collectSourceFiles(fullPath));
    } else if (entry.endsWith('.ts')) {
      files.push(fullPath);
    }
  }
  return files;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

describe('@xhis/core/clinical entry point guard', () => {
  it("package.json exports exactly '.' and './clinical'", () => {
    const pkg = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
      exports: Record<string, unknown>;
    };
    expect(Object.keys(pkg.exports).sort()).toEqual(['.', './clinical']);
  });

  it("src/index.ts never re-exports the clinical entry point, a domain, or the human path", () => {
    const index = stripComments(readFileSync(join(process.cwd(), 'src', 'index.ts'), 'utf8'));
    const offenders = [...index.matchAll(/from\s+['"]([^'"]+)['"]/g)]
      .map((m) => m[1] as string)
      .filter((spec) => /(^|\/)clinical(\.js)?$/.test(spec) || /\/instructions\//.test(spec) || /\/human\//.test(spec));
    expect(offenders).toEqual([]);
  });

  it('src/clinical.ts contains only export-from statements -- no logic', () => {
    const source = stripComments(readFileSync(join(process.cwd(), 'src', 'clinical.ts'), 'utf8'));
    const statements = source
      .split(';')
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
    const offenders = statements.filter((s) => !/^export\s+(type\s+)?(\*|\{[\s\S]*\})\s+from\s+['"][^'"]+['"]$/.test(s));
    expect(offenders).toEqual([]);
    expect(statements.length).toBeGreaterThan(0);
  });

  it("only allow-listed sibling packages import '@xhis/core/clinical'", () => {
    const packagesDir = join(process.cwd(), '..');
    const offenders: string[] = [];
    for (const pkg of readdirSync(packagesDir)) {
      if (pkg === 'xhis-core' || CLINICAL_CONSUMERS.includes(pkg)) continue;
      for (const file of collectSourceFiles(join(packagesDir, pkg, 'src'))) {
        if (/['"]@xhis\/core\/clinical['"]/.test(readFileSync(file, 'utf8'))) {
          offenders.push(file);
        }
      }
    }
    expect(offenders).toEqual([]);
  });
});
