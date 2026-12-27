import { readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The client side of CLAUDE.md's hybrid architecture (guardrail 2), as CI
 * checks instead of conventions. The client renders what the server resolved
 * and talks to it over HTTP; it holds no domain logic and no secrets of its
 * own, so:
 *
 * - it depends on no `@xhis/*` package -- not even for types (the wire
 *   contract is written out in `src/api/types.ts`);
 * - it reaches no sibling package by a relative path;
 * - `fetch` (and every other network primitive) lives only in
 *   `src/api/client.ts`, the one door where "what a request may carry" is
 *   decided;
 * - that file never mentions an actor: who is acting is the server's
 *   decision from the token, never something a request states;
 * - nothing is persisted in the browser (a session token in `localStorage`
 *   outlives the shift it was issued for), and no raw HTML is injected.
 */
const PACKAGE_ROOT = process.cwd();
const SRC = join(PACKAGE_ROOT, 'src');
const CLIENT_FILE = join(SRC, 'api', 'client.ts');

function collect(dir: string): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) files.push(...collect(full));
    else if (/\.(ts|tsx)$/.test(entry)) files.push(full);
  }
  return files;
}

function stripComments(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|[^:])\/\/.*$/gm, '$1');
}

const sources = collect(SRC).map((file) => ({ file, text: stripComments(readFileSync(file, 'utf8')) }));

const BANNED: readonly { label: string; pattern: RegExp; allowedIn?: string }[] = [
  { label: "an '@xhis/...' import", pattern: /(from|import\()\s*['"]@xhis\// },
  { label: "a require of '@xhis/...'", pattern: /require\(\s*['"]@xhis\// },
  { label: 'a raw network call outside the API client', pattern: /\b(fetch|XMLHttpRequest|WebSocket|EventSource)\b\s*[(.]|sendBeacon/, allowedIn: CLIENT_FILE },
  { label: 'browser storage', pattern: /\b(localStorage|sessionStorage|indexedDB)\b|document\.cookie/ },
  { label: 'raw HTML injection or eval', pattern: /dangerouslySetInnerHTML|\.innerHTML\s*=|\beval\s*\(|new\s+Function\s*\(/ },
];

describe('@xhis/client architecture guard', () => {
  it('has no dependency on any @xhis/* package', () => {
    const pkg = JSON.parse(readFileSync(join(PACKAGE_ROOT, 'package.json'), 'utf8')) as Record<string, Record<string, string> | undefined>;
    const names = [...Object.keys(pkg['dependencies'] ?? {}), ...Object.keys(pkg['devDependencies'] ?? {}), ...Object.keys(pkg['peerDependencies'] ?? {})];
    expect(names.filter((n) => n.startsWith('@xhis/'))).toEqual([]);
  });

  it('no relative import leaves this package', () => {
    const offenders: string[] = [];
    for (const { file, text } of sources) {
      for (const match of text.matchAll(/from\s+['"](\.[^'"]*)['"]/g)) {
        const target = resolve(dirname(file), match[1] as string);
        if (relative(SRC, target).startsWith('..')) offenders.push(`${relative(PACKAGE_ROOT, file)} imports ${match[1]}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it.each(BANNED)('src never contains $label', ({ pattern, allowedIn }) => {
    const offenders = sources.filter(({ file, text }) => file !== allowedIn && pattern.test(text)).map(({ file }) => relative(PACKAGE_ROOT, file));
    expect(offenders).toEqual([]);
  });

  it('the API client never mentions an actor', () => {
    const client = sources.find(({ file }) => file === CLIENT_FILE)!;
    expect(client.text).not.toMatch(/actor/i);
  });

  it('the patterns actually fire (guards against a regex that silently matches nothing)', () => {
    const find = (label: string) => BANNED.find((b) => b.label.startsWith(label))!.pattern;
    expect(find("an '@xhis/")).toSatisfy((p: RegExp) => p.test("import x from '@xhis/core';"));
    expect(find('a raw network call')).toSatisfy((p: RegExp) => p.test('await fetch(url)') && p.test('new WebSocket(u)') && !p.test('const prefetched = 1'));
    expect(find('browser storage')).toSatisfy((p: RegExp) => p.test('localStorage.setItem(k, v)') && p.test('document.cookie = x'));
    expect(find('raw HTML')).toSatisfy((p: RegExp) => p.test('<div dangerouslySetInnerHTML={x} />') && p.test('eval(code)'));
    expect(stripComments('const a = 1; // fetch(x)\n/* localStorage */ const b = "http://x";')).not.toContain('fetch');
    expect(stripComments('const url = "http://x";')).toContain('http://x');
  });
});
