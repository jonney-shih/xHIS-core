import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The CI-enforced half of `docs/CPOE_CLIENT_PLAN.md`'s Decision 1b, seen
 * from the consumer's side. `packages/xhis-core/tests/architecture/
 * clinicalEntryPoint.guard.test.ts` makes sure nobody *else* imports
 * `@xhis/core/clinical`; this makes sure `xhis-api` reaches `@xhis/core`
 * only through the two sanctioned specifiers, and never takes over work
 * that belongs elsewhere:
 *
 * - no other `@xhis/core/...` path, and no relative reach into
 *   `../xhis-core/` -- the same deep-import ban `xguard` lives under;
 * - no database driver (`pg`, ...): persistence goes through an
 *   `ImperativeShell` such as `@xhis/postgres-shell`, never written into
 *   a route handler; `@xhis/postgres-shell` and `@xhis/ldap-identity`
 *   themselves are imported only by the three composition modules in
 *   `COMPOSITION_MODULES` below;
 * - no client/DOM code: rendering is the client package's job.
 */
const BANNED: readonly { readonly label: string; readonly pattern: RegExp }[] = [
  {
    label: "a '@xhis/core/...' import other than '@xhis/core/clinical'",
    pattern: /from\s+['"]@xhis\/core\/(?!clinical['"])[^'"]+['"]/,
  },
  { label: "a require of '@xhis/core/...'", pattern: /require\(\s*['"]@xhis\/core\/[^'"]+['"]\s*\)/ },
  { label: "a relative import reaching into '../xhis-core/'", pattern: /from\s+['"][./]+xhis-core\/[^'"]+['"]/ },
  {
    label: 'a database driver import',
    pattern: /from\s+['"](pg|mysql2?|mongodb|better-sqlite3|sqlite3|prisma|@prisma\/client|typeorm|knex)['"]/,
  },
  {
    // The directory client lives in @xhis/ldap-identity, which this package
    // composes in server.ts; a raw LDAP library here would be a second,
    // unreviewed way to decide who holds a role.
    label: 'a directory (LDAP) client library import',
    pattern: /from\s+['"](ldapts|ldapjs|ldap-client|activedirectory2?)['"]/,
  },
  { label: 'a React import', pattern: /from\s+['"]react(-dom)?['"]/ },
  { label: 'a DOM document API call', pattern: /\bdocument\.\w/ },
  { label: 'a DOM window API call', pattern: /\bwindow\.\w/ },
  // The actor is whoever the verified token says -- `request.actorId`. Taking
  // it from anything a caller can set would let them act as someone else.
  { label: 'an actor id read from the request body, query or params', pattern: /request\.(body|query|params)\b[^;\n]*actor/i },
  { label: "an actor id read from a header other than 'authorization'", pattern: /headers\[?\.?['"]?x-actor/i },
];

// The only modules that may import the persistence / identity packages.
// Everything else (routes, read model, auth, app wiring) receives what it
// needs through `ApiServices`, so swapping a backing store never touches it.
const COMPOSITION_MODULES: readonly string[] = ['server.ts', 'postgresServices.ts', 'ldapIdentity.ts'];
const COMPOSED_PACKAGE = /from\s+['"]@xhis\/(postgres-shell|ldap-identity)['"]/;

function collectSourceFiles(dir: string): string[] {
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

describe('xhis-api boundary guard', () => {
  it("src/ reaches @xhis/core only via '@xhis/core' and '@xhis/core/clinical', and holds no DB driver or client code", () => {
    const offenders: string[] = [];
    for (const file of collectSourceFiles(join(process.cwd(), 'src'))) {
      const source = readFileSync(file, 'utf8');
      for (const { label, pattern } of BANNED) {
        if (pattern.test(source)) offenders.push(`${file} looks like ${label}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it('only the composition modules import @xhis/postgres-shell or @xhis/ldap-identity', () => {
    const srcRoot = join(process.cwd(), 'src');
    const offenders = collectSourceFiles(srcRoot)
      .filter((file) => COMPOSED_PACKAGE.test(readFileSync(file, 'utf8')))
      .map((file) => file.slice(srcRoot.length + 1))
      .filter((relativePath) => !COMPOSITION_MODULES.includes(relativePath));
    expect(offenders).toEqual([]);
  });

  it("package.json lists no database or directory driver as a runtime dependency (pg is allowed as a devDependency, for the integration test only)", () => {
    const manifest = JSON.parse(readFileSync(join(process.cwd(), 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    const banned = /^(pg|mysql2?|mongodb|better-sqlite3|sqlite3|prisma|@prisma\/client|typeorm|knex|ldapts|ldapjs|ldap-client|activedirectory2?)$/;
    expect(Object.keys(manifest.dependencies ?? {}).filter((name) => banned.test(name))).toEqual([]);
  });

  it('the patterns actually fire (guards against a regex that silently matches nothing)', () => {
    const [deep, , relative, driver, directory] = BANNED;
    expect(deep!.pattern.test("import x from '@xhis/core/dist/agentic/shell/act.js';")).toBe(true);
    expect(deep!.pattern.test("import x from '@xhis/core/clinical';")).toBe(false);
    expect(relative!.pattern.test("import x from '../../xhis-core/src/index.js';")).toBe(true);
    expect(driver!.pattern.test("import { Pool } from 'pg';")).toBe(true);
    // Persistence goes through the shell package, which is allowed; the driver behind it is not.
    expect(driver!.pattern.test("import { createPostgresShellHandle } from '@xhis/postgres-shell';")).toBe(false);
    expect(directory!.pattern.test("import { Client } from 'ldapts';")).toBe(true);
    // Composing the identity package is the sanctioned route; the library behind it is not.
    expect(directory!.pattern.test("import { createLdapDirectoryClient } from '@xhis/ldap-identity';")).toBe(false);
    expect(COMPOSED_PACKAGE.test("import { createPostgresShellHandle } from '@xhis/postgres-shell';")).toBe(true);
    expect(COMPOSED_PACKAGE.test("import { createLdapDirectoryClient } from '@xhis/ldap-identity';")).toBe(true);
    expect(COMPOSED_PACKAGE.test("import { x } from '@xhis/core';")).toBe(false);
    const fromBody = BANNED.find((b) => b.label.startsWith('an actor id read from the request body'))!;
    expect(fromBody.pattern.test('const actor = request.body.actorId;')).toBe(true);
    expect(fromBody.pattern.test('const who = request.query.actor;')).toBe(true);
    expect(fromBody.pattern.test('const who = request.actorId;')).toBe(false);
  });
});
