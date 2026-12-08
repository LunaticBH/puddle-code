import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, expect, it } from 'vitest';
const script = fileURLToPath(new URL('../../../../scripts/plan-release.mjs', import.meta.url));
const roots: string[] = [];
afterEach(() => roots.splice(0).forEach((root) => rmSync(root, { recursive: true, force: true })));
function fixture() {
  const root = mkdtempSync(join(tmpdir(), 'puddle-component-plan-'));
  roots.push(root);
  const put = (path: string, text: string) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  const git = (...args: string[]) =>
    execFileSync('git', args, {
      cwd: root,
      stdio: 'pipe',
      env: {
        ...process.env,
        GIT_AUTHOR_NAME: 'Test',
        GIT_AUTHOR_EMAIL: 'test@example.test',
        GIT_COMMITTER_NAME: 'Test',
        GIT_COMMITTER_EMAIL: 'test@example.test',
      },
    });
  git('init', '-q');
  for (const file of [
    'packages/daemon/src/index.ts',
    'packages/daemon/src/runtime/index.ts',
    'packages/daemon/src/updates/worker/index.ts',
    'packages/connector/src/index.ts',
  ])
    put(file, 'console.log(1);');
  put(
    'release-manifest.json',
    JSON.stringify({
      format: 1,
      version: '1.0.0',
      components: { cockpit: '1.0.0', daemon: '1.0.0', runtime: '1.0.0' },
    }),
  );
  git('add', '.');
  git('commit', '-qm', 'baseline');
  git('tag', 'v1.0.0');
  const plan = (version = '1.0.1', base = 'v1.0.0', components = 'auto') =>
    JSON.parse(
      execFileSync(
        process.execPath,
        [script, '--version', version, '--base', base, '--components', components, '--dry-run'],
        { cwd: root, encoding: 'utf8', stdio: 'pipe' },
      ),
    );
  return { root, put, git, plan };
}
it('skips both hosts for a frontend-only change', () => {
  const f = fixture();
  f.put('packages/web/src/ui.ts', 'new UI');
  expect(f.plan().components).toEqual({ frontend: '1.0.1', daemon: '1.0.0', runtime: '1.0.0' });
});
it.each(['daemon', 'runtime'] as const)(
  'publishes only the changed %s import closure',
  (component) => {
    const f = fixture();
    f.put(
      component === 'runtime'
        ? 'packages/daemon/src/runtime/index.ts'
        : 'packages/daemon/src/index.ts',
      'console.log(2);',
    );
    expect(f.plan().components).toEqual({
      frontend: '1.0.1',
      daemon: '1.0.0',
      runtime: '1.0.0',
      [component]: '1.0.1',
    });
  },
);
it('resolves the shared platform subpath inside the analysed daemon closure', () => {
  const f = fixture();
  f.put('packages/shared/src/node/platform.ts', 'export const windows = false;');
  f.put(
    'packages/daemon/src/index.ts',
    "import { windows } from '@puddle/shared/node/platform';\nconsole.log(windows);",
  );
  expect(f.plan().components).toEqual({ frontend: '1.0.1', daemon: '1.0.1', runtime: '1.0.0' });
});
it('bundles the real shipped host closures with the release aliases', () => {
  const closures = new URL('../../../../scripts/lib/releases/closures.mjs', import.meta.url).href;
  const repo = fileURLToPath(new URL('../../../../', import.meta.url));
  const out = execFileSync(
    process.execPath,
    [
      '--input-type=module',
      '-e',
      `const { hostClosures } = await import(${JSON.stringify(closures)});
const c = await hostClosures(${JSON.stringify(repo)});
console.log(JSON.stringify({ daemon: [...c.daemon], runtime: [...c.runtime] }));`,
    ],
    { encoding: 'utf8', stdio: 'pipe' },
  );
  const { daemon, runtime } = JSON.parse(out) as { daemon: string[]; runtime: string[] };
  // pty-spawn.ts reaches both hosts through '@puddle/shared/node/platform'.
  expect(daemon).toContain('packages/daemon/src/pty/pty-spawn.ts');
  expect(runtime).toContain('packages/daemon/src/pty/pty-spawn.ts');
}, 60_000);
it('retains deferred changes by comparing against the last component publication', () => {
  const f = fixture();
  f.put('packages/daemon/src/index.ts', 'console.log(2);');
  f.put('release-manifest.json', JSON.stringify(f.plan('1.0.1', 'v1.0.0', 'frontend')));
  f.git('add', '.');
  f.git('commit', '-qm', 'deliberately defer host');
  f.git('tag', 'v1.0.1');
  expect(f.plan('1.0.2', 'v1.0.1').components).toEqual({
    frontend: '1.0.2',
    daemon: '1.0.2',
    runtime: '1.0.0',
  });
});
it('publishes both hosts for a shared installer change', () => {
  const f = fixture();
  f.put('scripts/install.sh', '# changed');
  expect(f.plan().components).toEqual({ frontend: '1.0.1', daemon: '1.0.1', runtime: '1.0.1' });
});

it('requires a complete transition release before excluding components', () => {
  const f = fixture();
  f.git('rm', 'release-manifest.json');
  f.git('commit', '-qm', 'legacy release');
  f.git('tag', 'v1.0.1');
  expect(() => f.plan('1.0.2', 'v1.0.1', 'frontend')).toThrow();
  expect(f.plan('1.0.2', 'v1.0.1', 'all').components).toEqual({
    frontend: '1.0.2',
    daemon: '1.0.2',
    runtime: '1.0.2',
  });
});

it('stages canonical and compatible manifests from the same validated plan', () => {
  const f = fixture();
  const plan = f.plan();
  expect(plan.format).toBe(2);
  f.put('release-manifest.json', JSON.stringify(plan));
  execFileSync(
    process.execPath,
    [
      fileURLToPath(new URL('../../../../scripts/check-release-plan.mjs', import.meta.url)),
      plan.version,
      '--stage',
    ],
    { cwd: f.root, stdio: 'pipe' },
  );
  const read = (name: string) =>
    JSON.parse(readFileSync(join(f.root, 'dist-release', name), 'utf8'));
  expect(read('release-manifest-v2.json')).toEqual(plan);
  expect(read('release-manifest.json')).toEqual({
    format: 1,
    version: plan.version,
    components: {
      cockpit: plan.components.frontend,
      daemon: plan.components.daemon,
      runtime: plan.components.runtime,
    },
  });
});
