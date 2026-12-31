/**
 * The gate check of peer agents X24 (roadmap section 10): the test files the
 * acceptance document names in its automated coverage against the Windows
 * gate lists.
 *
 * - A daemon, cli or connector test file the coverage names by its path
 *   (`daemon/test/...` or `packages/daemon/test/...`) is in its own project's
 *   list, never another's, unless the coverage's "Outside the Windows gate"
 *   list names it with a reason.
 * - A shared or web test file has no gate list. It is only checked to be named
 *   and to exist.
 * - A bare or partial name (`asks.test.ts`, `history/launch-unchanged.test.ts`)
 *   names an importer that a run paragraph ran. It must match an existing test
 *   file, and is not checked against a list, since several files can share it.
 * - Every peer test file (`daemon/test/peers/`, `web/test/peers/`, and the
 *   `peer-*` files of shared and connector) is named in the coverage, by its
 *   project path or by a bare or partial name that ends no other test file.
 *
 * It failed first with three daemon files named by path and in no list:
 * `sessions/launch-options.test.ts`, `sessions/transcript/service.test.ts`
 * and `storage/runtime-retention/inventory.test.ts`. Its bare name case
 * failed first on the earlier rule, where any name ending a peer file named
 * it.
 *
 * It reads only files of this repository and writes nothing.
 */
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const repo = fileURLToPath(new URL('../../../../', import.meta.url));
const read = (path: string) => readFileSync(join(repo, path), 'utf8');

const ACCEPTANCE = 'docs/acceptance/workspace/peer-agents.md';
const OUTSIDE_HEADING = '### Outside the Windows gate';
const TEST_NAME = /[A-Za-z0-9_./@-]*\.test\.(?:ts|tsx|mts|mjs|js)/g;
const GATED = ['daemon', 'cli', 'connector'] as const;

/** The text from `heading` to the next heading of the same or a higher level. */
function section(text: string, heading: string): string {
  const start = text.indexOf(`\n${heading}\n`);
  if (start < 0) return '';
  const level = heading.split(' ')[0]!;
  const rest = text.slice(start + heading.length + 2);
  const next = rest.search(new RegExp(`\\n#{1,${level.length}} `));
  return next < 0 ? rest : rest.slice(0, next);
}

const doc = read(ACCEPTANCE);
const coverage = section(doc, '## Automated coverage');
const outside = section(coverage, OUTSIDE_HEADING);
const names = [...new Set(coverage.match(TEST_NAME) ?? [])].sort();

/** Every test file of every package, repository-relative with `/`. */
function testFiles(): string[] {
  const found: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(join(repo, dir))) {
      if (entry === 'node_modules' || entry === 'dist') continue;
      const path = `${dir}/${entry}`;
      if (statSync(join(repo, path)).isDirectory()) walk(path);
      else if (/\.test\.(?:ts|tsx|mts|mjs|js)$/.test(entry)) found.push(path);
    }
  };
  for (const pkg of readdirSync(join(repo, 'packages'))) {
    for (const tree of ['test', 'e2e'])
      if (existsSync(join(repo, 'packages', pkg, tree))) walk(`packages/${pkg}/${tree}`);
  }
  return found.sort();
}

const files = testFiles();
const packages = new Set(readdirSync(join(repo, 'packages')));

/** A name written with its project, as a repository path, else null. */
function qualified(name: string): string | null {
  const path = name.startsWith('packages/') ? name : `packages/${name}`;
  const [, pkg, tree] = path.split('/');
  return pkg !== undefined && packages.has(pkg) && (tree === 'test' || tree === 'e2e')
    ? path
    : null;
}

/** The gate list a qualified daemon, cli or connector file belongs in, else null. */
function ownList(path: string): string | null {
  const [, pkg, tree] = path.split('/');
  if (!(GATED as readonly string[]).includes(pkg!)) return null;
  return `packages/${pkg}/${tree}/windows-gate.txt`;
}

const lists = new Map<string, Set<string>>();
for (const pkg of GATED) {
  for (const tree of ['test', 'e2e']) {
    const list = `packages/${pkg}/${tree}/windows-gate.txt`;
    if (existsSync(join(repo, list)))
      lists.set(list, new Set(read(list).split('\n').filter(Boolean)));
  }
}

/**
 * Whether `given` names `file`: by its project path, or by a bare or partial
 * name that ends `file` and no other test file in `all`. A bare name shared
 * with another file (a run paragraph's importer elsewhere) names neither.
 */
function namesFile(file: string, given: readonly string[], all: readonly string[]): boolean {
  return given.some((name) => {
    if (qualified(name) !== null) return qualified(name) === file;
    const ends = all.filter((other) => other.endsWith(`/${name}`));
    return ends.length === 1 && ends[0] === file;
  });
}

const exempt = new Set(
  (outside.match(TEST_NAME) ?? []).map((name) => qualified(name) ?? `unqualified: ${name}`),
);

describe('the acceptance document against the Windows gate lists (X24)', () => {
  it('has an automated coverage section that names test files', () => {
    expect(coverage.length).toBeGreaterThan(0);
    expect(names.length).toBeGreaterThan(50);
  });

  it('names only test files that exist', () => {
    const missing = names.filter((name) => {
      const path = qualified(name);
      return path !== null
        ? !files.includes(path)
        : !files.some((file) => file.endsWith(`/${name}`));
    });
    expect(missing).toEqual([]);
  });

  it('puts every daemon, cli and connector file it names by path in its own gate list', () => {
    const problems: string[] = [];
    const paths = new Set(names.map(qualified).filter((path) => path !== null));
    for (const path of paths) {
      const own = ownList(path);
      if (own === null) continue;
      for (const [list, entries] of lists) {
        if (list !== own && entries.has(path)) problems.push(`${path} is in ${list}`);
      }
      if (!lists.get(own)?.has(path) && !exempt.has(path))
        problems.push(`${path} is not in ${own}`);
    }
    expect(problems).toEqual([]);
  });

  it('lists outside the gate only files that are outside it, each with a reason', () => {
    const problems: string[] = [];
    for (const path of exempt) {
      if (path.startsWith('unqualified: ')) {
        problems.push(`${path.slice(13)} needs its project path`);
        continue;
      }
      const own = ownList(path);
      if (own === null) problems.push(`${path} has no gate list to be outside`);
      else if (lists.get(own)?.has(path)) problems.push(`${path} is in ${own}`);
    }
    for (const line of outside.split('\n').filter((l) => l.startsWith('- '))) {
      const reason = line.replace(TEST_NAME, '').replace(/[`\s:.,-]/g, '');
      if (reason.length < 10) problems.push(`no reason: ${line}`);
    }
    expect(problems).toEqual([]);
  });

  it('names every peer test file', () => {
    const peerFiles = files.filter(
      (file) =>
        file.startsWith('packages/daemon/test/peers/') ||
        file.startsWith('packages/web/test/peers/') ||
        /^packages\/(?:shared|connector)\/test\/peer-[^/]+$/.test(file),
    );
    expect(peerFiles.length).toBeGreaterThan(20);
    const unnamed = peerFiles.filter((file) => !namesFile(file, names, files));
    expect(unnamed).toEqual([]);
  });

  it('counts a bare name only when it ends exactly one test file', () => {
    const all = [
      'packages/connector/test/asks.test.ts',
      'packages/daemon/test/peers/asks.test.ts',
      'packages/daemon/test/peers/takeover.test.ts',
    ];
    // Another package's importer shares the bare name: it names neither file.
    expect(namesFile(all[1]!, ['asks.test.ts'], all)).toBe(false);
    expect(namesFile(all[1]!, ['peers/asks.test.ts'], all)).toBe(true);
    expect(namesFile(all[1]!, ['daemon/test/peers/asks.test.ts'], all)).toBe(true);
    expect(namesFile(all[2]!, ['takeover.test.ts'], all)).toBe(true);
  });
});
