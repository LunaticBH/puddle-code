import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { hostStageReceiptSchema } from '../../src/installation/stage.js';
import {
  createStageReceipt,
  hashStageTree,
  STAGE_RECEIPT_MARKER,
  verifyStageReceipt,
} from '../../src/node/installation/windows/receipt.js';

/**
 * The S4-5 receipt port against install.sh's own heredoc, read from the
 * script's text. With a POSIX platform the port must give the same digest
 * and the same receipt bytes. The script itself is never changed.
 */
const windows = process.platform === 'win32';
const INSTALL_SH = fileURLToPath(new URL('../../../../scripts/install.sh', import.meta.url));
const GENERATION = '0.5.0~abcdef';
const temporary: string[] = [];

afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});

function directory(prefix: string): string {
  const path = realpathSync(mkdtempSync(join(tmpdir(), prefix)));
  temporary.push(path);
  return path;
}

/** The receipt heredoc: the node programme fed to `$DEST/bin/node` for `RECEIPT=$(…)`. */
function receiptHeredoc(): string {
  const lines = readFileSync(INSTALL_SH, 'utf8').split('\n');
  const start = lines.findIndex((line) => line.includes('RECEIPT=$("$DEST/bin/node"'));
  expect(start).toBeGreaterThan(0);
  const end = lines.findIndex((line, index) => index > start && line === 'NODE');
  const body = lines.slice(start + 1, end).join('\n');
  expect(body).toContain("const marker = '.puddle-stage.json';");
  return body + '\n';
}

/** One release tree, built identically under each parent. */
function release(parent: string): string {
  const root = join(parent, GENERATION);
  mkdirSync(join(root, 'bin'), { recursive: true });
  mkdirSync(join(root, 'daemon', 'node_modules', 'pkg'), { recursive: true });
  writeFileSync(join(root, 'VERSION'), '0.5.0\n');
  writeFileSync(join(root, 'PROTOCOL'), '28.62\n');
  writeFileSync(join(root, 'RUNTIME_PROTOCOL'), '1.3\n');
  writeFileSync(join(root, 'bin', 'node'), 'not really node\n');
  writeFileSync(join(root, 'daemon', 'puddled.mjs'), 'export {};\n'.repeat(1000));
  writeFileSync(join(root, 'daemon', 'node_modules', 'pkg', 'index.js'), Buffer.alloc(70_000, 7));
  writeFileSync(join(root, 'daemon', 'node_modules', 'pkg', 'empty'), '');
  if (!windows) {
    chmodSync(join(root, 'bin', 'node'), 0o755);
    chmodSync(join(root, 'daemon', 'puddled.mjs'), 0o644);
    chmodSync(join(root, 'daemon', 'node_modules'), 0o750);
    symlinkSync('../bin/node', join(root, 'daemon', 'node'));
  }
  return root;
}

function archive(parent: string): string {
  const path = join(parent, 'puddled.tar.gz');
  writeFileSync(path, Buffer.from('an archive snapshot'));
  return path;
}

describe('the receipt port against install.sh', () => {
  it.each(['daemon', 'runtime'] as const)(
    'writes the heredoc’s %s receipt byte for byte with a POSIX platform',
    async (component) => {
      const script = directory('puddle-receipt-sh-');
      const port = directory('puddle-receipt-port-');
      const scriptRoot = release(script);
      const portRoot = release(port);
      const args = [
        scriptRoot,
        component,
        '0.5.0',
        archive(script),
        '1', // checksum verified
        '1', // create the receipt
        '',
      ];
      // On Windows the heredoc's directory fsync fails (EPERM): a preload in
      // the child alone skips it. The digest logic is untouched.
      const preload = join(script, 'skip-directory-fsync.cjs');
      writeFileSync(
        preload,
        `const fs = require('node:fs'); const fsync = fs.fsyncSync;
         fs.fsyncSync = (fd) => { try { fsync(fd); } catch (e) { if (e.code !== 'EPERM') throw e; } };`,
      );
      const result = spawnSync(
        process.execPath,
        [...(windows ? ['--require', preload] : []), '--input-type=commonjs', '-', ...args],
        { input: receiptHeredoc(), encoding: 'utf8', windowsHide: true, timeout: 60_000 },
      );
      expect(result.stderr).toBe('');
      expect(result.status).toBe(0);
      const ported = await createStageReceipt(
        portRoot,
        { component, version: '0.5.0', archive: archive(port), checksumVerified: true },
        { platform: 'linux' },
      );
      expect(JSON.stringify(ported)).toBe(result.stdout);
      expect(readFileSync(join(portRoot, STAGE_RECEIPT_MARKER))).toEqual(
        readFileSync(join(scriptRoot, STAGE_RECEIPT_MARKER)),
      );
      expect(hostStageReceiptSchema.parse(ported)).toEqual(ported);
      expect(await hashStageTree(portRoot, { platform: 'linux' })).toBe(ported.record.tree_sha256);
    },
  );

  it.skipIf(windows)('verifies its own receipt as the heredoc’s activation does', async () => {
    const root = release(directory('puddle-receipt-verify-'));
    const receipt = await createStageReceipt(
      root,
      {
        component: 'daemon',
        version: '0.5.0',
        archive: archive(join(root, '..')),
        checksumVerified: false,
      },
      { platform: 'linux' },
    );
    const input = {
      component: 'daemon' as const,
      version: '0.5.0',
      expectedDigest: receipt.digest,
    };
    await verifyStageReceipt(root, input, { platform: 'linux' });
    writeFileSync(join(root, 'VERSION'), '0.5.1\n');
    await expect(verifyStageReceipt(root, input, { platform: 'linux' })).rejects.toThrow(
      'no longer matches',
    );
  });
});

describe('the Windows tree digest', () => {
  it('has no mode bits, so it differs from the POSIX one and is equal for equal trees', async () => {
    const first = release(directory('puddle-receipt-w1-'));
    const second = release(directory('puddle-receipt-w2-'));
    const posix = await hashStageTree(first, { platform: 'linux' });
    const native = await hashStageTree(first, { platform: 'win32' });
    expect(native).not.toBe(posix);
    expect(await hashStageTree(second, { platform: 'win32' })).toBe(native);
    writeFileSync(join(second, 'VERSION'), '0.5.1\n');
    expect(await hashStageTree(second, { platform: 'win32' })).not.toBe(native);
  });

  it('enforces install.sh’s bounds', async () => {
    const root = release(directory('puddle-receipt-bounds-'));
    await expect(hashStageTree(root, { platform: 'win32', limits: { files: 3 } })).rejects.toThrow(
      'Stage verification limit exceeded',
    );
    await expect(
      hashStageTree(root, { platform: 'win32', limits: { bytes: 1000 } }),
    ).rejects.toThrow('Stage verification limit exceeded');
    let now = 0;
    await expect(
      hashStageTree(root, { platform: 'win32', now: () => (now += 20_000) }),
    ).rejects.toThrow('Stage verification limit exceeded');
  });

  it.runIf(windows)('flags a reparse point and checks a Windows receipt round trip', async () => {
    const parent = directory('puddle-receipt-native-');
    const root = release(parent);
    const plain = await hashStageTree(root, { platform: 'win32' });
    symlinkSync(join(root, 'bin'), join(root, 'daemon', 'linked'), 'junction');
    const linked = await hashStageTree(root, { platform: 'win32' });
    expect(linked).not.toBe(plain);
    const receipt = await createStageReceipt(
      root,
      { component: 'daemon', version: '0.5.0', archive: archive(parent), checksumVerified: true },
      { platform: 'win32' },
    );
    expect(receipt.record.tree_sha256).toBe(linked);
    const input = {
      component: 'daemon' as const,
      version: '0.5.0',
      expectedDigest: receipt.digest,
    };
    await verifyStageReceipt(root, input, { platform: 'win32' });
    await expect(
      verifyStageReceipt(root, { ...input, expectedDigest: '0'.repeat(64) }, { platform: 'win32' }),
    ).rejects.toThrow('digest mismatch');
    // A receipt is written once: never over an existing one.
    await expect(
      createStageReceipt(
        root,
        { component: 'daemon', version: '0.5.0', archive: archive(parent), checksumVerified: true },
        { platform: 'win32' },
      ),
    ).rejects.toThrow(expect.objectContaining({ code: 'EEXIST' }));
    // A reparse point at the marker is refused (a junction needs no privilege).
    const marker = join(root, STAGE_RECEIPT_MARKER);
    unlinkSync(marker);
    symlinkSync(parent, marker, 'junction');
    await expect(verifyStageReceipt(root, input, { platform: 'win32' })).rejects.toThrow(
      'Invalid stage receipt',
    );
  });
});
