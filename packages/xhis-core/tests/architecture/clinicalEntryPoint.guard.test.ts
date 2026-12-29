import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The CI-enforced half of `docs/CPOE_CLIENT_PLAN.md`'s Decision 1b:
 * `@xhis/core/clinical` is the *only* sanctioned way for code outside
 * `packages/xhis-core/src` to reach the example clinical domains and the
 * `actHuman` write path. `process.cwd()` is `packages/xhis-core` when
 * this runs (npm sets it per workspace); the repo root is two levels up.
 *
 * Five independent things are checked:
 *
 * 1. `package.json`'s `exports` map names exactly `.` and `./clinical` --
 *    a third subpath would be a new, unreviewed public surface.
 * 2. `src/clinical.ts` is re-exports only -- no logic, no side effects.
 * 3. The root export (`src/index.ts`) never reaches into
 *    `instructions/` or `clinical.js` -- the root stays domain-agnostic.
 * 4. Nothing outside this package (other packages' `src`/`tests`,
 *    `scripts/`) deep-imports `xhis-core/dist` or `xhis-core/src`, or an
 *    `@xhis/core/<anything but clinical>` subpath. (`xguard`'s own guard
 *    additionally bans `@xhis/core/clinical` for the ops domain.)
 * 5. Only an allow-listed sibling package may import `@xhis/core/clinical`
 *    at all. Check 4 stops a deep path; this stops the sanctioned one
 *    being taken up by a package with no clinical business. Today the
 *    only clinical consumer is the HTTP adapter (`xhis-api`); add a
 *    package here deliberately, in the same change that gives it a reason.
 */
const CLINICAL_CONSUMERS: readonly string[] = ['xhis-api'];

const packageRoot = process.cwd();
const repoRoot = join(packageRoot, '..', '..');

function collectFiles(dir: string, extensions: readonly string[]): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    if (entry === 'node_modules' || entry === 'dist') continue;
    const fullPath = join(dir, entry);
    if (statSync(fullPath).isDirectory()) {
      files.push(...collectFiles(fullPath, extensions));
    } else if (extensions.some((extension) => entry.endsWith(extension))) {
      files.push(fullPath);
    }
  }
  return files;
}

describe('@xhis/core/clinical entry point guard', () => {
  it("package.json exports exactly '.' and './clinical'", () => {
    const pkg = JSON.parse(readFileSync(join(packageRoot, 'package.json'), 'utf8')) as {
      exports: Record<string, unknown>;
    };
    expect(Object.keys(pkg.exports).sort()).toEqual(['.', './clinical']);
  });

  it('src/clinical.ts contains only comments and re-exports', () => {
    const source = readFileSync(join(packageRoot, 'src', 'clinical.ts'), 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '');
    // Every remaining statement must be an `export ... from '...';`.
    const statements = source
      .split(';')
      .map((statement) => statement.trim())
      .filter((statement) => statement.length > 0);
    const offenders = statements.filter((statement) => !/^export\s[\s\S]+\sfrom\s+'[^']+'$/.test(statement));
    expect(offenders).toEqual([]);
    expect(statements.length).toBeGreaterThan(0);
  });

  it('the root export stays domain-agnostic: index.ts never reaches into instructions/ or clinical', () => {
    const source = readFileSync(join(packageRoot, 'src', 'index.ts'), 'utf8');
    const importPaths = [...source.matchAll(/from\s+'([^']+)'/g)].map((match) => match[1]!);
    const offenders = importPaths.filter((path) => path.includes('/instructions/') || path.includes('clinical'));
    expect(offenders).toEqual([]);
  });

  it("nothing outside this package deep-imports xhis-core's internals or any @xhis/core subpath other than /clinical", () => {
    const roots = [
      join(repoRoot, 'scripts'),
      ...readdirSync(join(repoRoot, 'packages'))
        .filter((name) => name !== 'xhis-core')
        .map((name) => join(repoRoot, 'packages', name)),
    ];
    const patterns: readonly RegExp[] = [
      /xhis-core\/(dist|src)\//,
      /['"]@xhis\/core\/(?!clinical['"])[^'"]+['"]/,
    ];
    const offenders: string[] = [];
    for (const root of roots) {
      for (const file of collectFiles(root, ['.ts', '.mjs', '.js'])) {
        const source = readFileSync(file, 'utf8');
        for (const pattern of patterns) {
          if (pattern.test(source)) offenders.push(`${file} matched ${pattern}`);
        }
      }
    }
    // The xguard boundary guard itself legitimately names the banned
    // patterns as test data; every other file must be clean.
    expect(offenders.filter((offender) => !offender.includes('coreBoundary.guard.test.ts'))).toEqual([]);
  });
  it("only allow-listed sibling packages import '@xhis/core/clinical'", () => {
    const offenders: string[] = [];
    for (const name of readdirSync(join(repoRoot, 'packages'))) {
      if (name === 'xhis-core' || CLINICAL_CONSUMERS.includes(name)) continue;
      for (const file of collectFiles(join(repoRoot, 'packages', name), ['.ts', '.tsx', '.mjs', '.js'])) {
        // The packages' own boundary guards name the specifier as test data.
        if (file.endsWith('.guard.test.ts')) continue;
        if (/['"]@xhis\/core\/clinical['"]/.test(readFileSync(file, 'utf8'))) offenders.push(file);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('the allow-list names only packages that exist (a rename must not silently leave a stale entry)', () => {
    const packages = readdirSync(join(repoRoot, 'packages'));
    expect(CLINICAL_CONSUMERS.filter((name) => !packages.includes(name))).toEqual([]);
  });
});
