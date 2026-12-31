import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { buildVersion } from '../lib/build-version.mjs';

test('display labels follow release tags, commits and tracked/untracked changes', () => {
  const root = mkdtempSync(join(tmpdir(), 'puddle-build-version-'));
  const git = (...args) =>
    execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true }).trim();
  try {
    assert.equal(buildVersion(root, '0.1.0'), '0.1.0');
    git('init', '-q');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    writeFileSync(join(root, '.gitignore'), 'generated\n');
    writeFileSync(join(root, 'source'), 'one');
    git('add', '.');
    git('commit', '-qm', 'initial');
    const first = git('rev-parse', 'HEAD').slice(0, 7);
    assert.equal(buildVersion(root, '0.1.0'), `0.1.0+${first}`);
    git('tag', 'v1.2.3');
    writeFileSync(join(root, 'generated'), 'ignored output');
    assert.equal(buildVersion(root, '0.1.0'), '1.2.3');
    writeFileSync(join(root, 'source'), 'two');
    assert.equal(buildVersion(root, '0.1.0'), `1.2.3+${first}.dirty`);
    git('add', '.');
    assert.equal(buildVersion(root, '0.1.0'), `1.2.3+${first}.dirty`);
    git('commit', '-qm', 'next');
    git('tag', 'ci/check');
    git('tag', 'v99-invalid');
    const next = git('rev-parse', 'HEAD').slice(0, 7);
    assert.equal(buildVersion(root, '0.1.0'), `1.2.3+${next}`);
    writeFileSync(join(root, 'untracked'), 'new');
    assert.equal(buildVersion(root, '0.1.0'), `1.2.3+${next}.dirty`);
    rmSync(join(root, 'untracked'));
    git('tag', '-a', 'v1.2.4', '-m', 'release');
    assert.equal(buildVersion(root, '0.1.0'), '1.2.4');
    git('checkout', '--detach', '-q');
    assert.equal(buildVersion(root, '0.1.0'), '1.2.4');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
