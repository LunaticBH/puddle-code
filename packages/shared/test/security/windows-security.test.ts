import { execFileSync, spawn } from 'node:child_process';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  atomicPrivateJson,
  initialisePrivateHome,
  ipcPath,
  listenPrivate,
  proveRuntimePipe,
  readPrivateJson,
  rotateIpcNonce,
} from '../../src/node/security.js';
import { currentWindowsUserSid, restrictWindowsDirectory } from '../../src/node/windows-acl.js';
import { windowsProcessOwnerSid } from '../../src/node/windows-process-table.js';
import { runtimePipeServer, type RuntimePipeBehaviour } from '../helpers/runtime-pipe-server.js';

const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});
function fixture() {
  const parent = mkdtempSync(join(tmpdir(), 'puddle-windows-home-'));
  temporary.push(parent);
  return { parent, home: join(parent, '.puddle') };
}
const icacls = (path: string) =>
  execFileSync(join(process.env.SystemRoot!, 'System32', 'icacls.exe'), [path], {
    encoding: 'utf8',
    windowsHide: true,
  });

describe.skipIf(process.platform !== 'win32')('Windows Puddle home', () => {
  it('gives a new home a protected owner, SYSTEM and Administrators DACL', () => {
    const { home } = fixture();
    initialisePrivateHome(home);
    const acl = icacls(home);
    expect(acl).not.toContain('(I)'); // nothing inherited from the parent
    expect(acl.match(/\(OI\)\(CI\)\(F\)/g)).toHaveLength(3);
    // Files created inside inherit the same three entries.
    writeFileSync(join(home, 'file'), '');
    expect(icacls(join(home, 'file')).match(/\(I\)\(F\)/g)).toHaveLength(3);
  });

  it('leaves the ACL of an existing home in the profile alone', () => {
    const { home } = fixture();
    mkdirSync(home);
    const before = icacls(home);
    initialisePrivateHome(home);
    expect(icacls(home)).toBe(before);
  });

  // Each case runs Get-Acl and icacls several times, which a loaded machine can slow past 5 s.
  describe('outside the profile', { timeout: 60_000 }, () => {
    // tmpdir() is inside the profile, so another folder plays the profile here.
    const savedProfile = process.env.USERPROFILE;
    beforeEach(() => {
      process.env.USERPROFILE = mkdtempSync(join(tmpdir(), 'puddle-other-profile-'));
      temporary.push(process.env.USERPROFILE);
    });
    afterEach(() => {
      process.env.USERPROFILE = savedProfile;
    });
    const grant = (path: string, ...entries: string[]) =>
      execFileSync(
        join(process.env.SystemRoot!, 'System32', 'icacls.exe'),
        [path, '/grant', ...entries],
        {
          windowsHide: true,
        },
      );

    it('leaves an existing owner-only home alone', () => {
      const { home } = fixture();
      mkdirSync(home);
      // The temporary folder's own DACL may admit others (a sandbox group, an
      // orphaned SID), so the fixture is made owner-only first.
      restrictWindowsDirectory(home, currentWindowsUserSid());
      const before = icacls(home);
      initialisePrivateHome(home);
      expect(icacls(home)).toBe(before);
    });

    it('restricts a shared home holding state, inside it too, then refuses it', () => {
      // As under C:\ or D:\: inherited Authenticated Users Modify, plus an explicit Everyone read.
      const { parent, home } = fixture();
      grant(parent, '*S-1-5-11:(OI)(CI)M');
      mkdirSync(join(home, 'logs'), { recursive: true });
      writeFileSync(join(home, 'logs', 'cockpit.log'), '');
      grant(home, '*S-1-1-0:(OI)(CI)R');
      expect(icacls(home)).toMatch(/\(M\)/);
      // A handle opened on cockpit.log meanwhile outlives any new DACL.
      expect(() => initialisePrivateHome(home)).toThrow('move the home aside');
      const acl = icacls(home);
      expect(acl).not.toContain('(I)');
      expect(acl.match(/\(OI\)\(CI\)\(F\)/g)).toHaveLength(3);
      expect(acl).not.toMatch(/\((M|R)\)/);
      expect(icacls(join(home, 'logs', 'cockpit.log')).match(/\(I\)\(F\)/g)).toHaveLength(3);
    });

    it('repairs and adopts a shared home that holds nothing', () => {
      // A folder made by hand under D:\ and named as PUDDLE_HOME.
      const { parent, home } = fixture();
      grant(parent, '*S-1-5-11:(OI)(CI)M');
      mkdirSync(home);
      expect(icacls(home)).toMatch(/\(M\)/);
      initialisePrivateHome(home);
      const acl = icacls(home);
      expect(acl).not.toContain('(I)');
      expect(acl.match(/\(OI\)\(CI\)\(F\)/g)).toHaveLength(3);
      expect(existsSync(join(home, 'unverified'))).toBe(false);
      expect(ipcPath(home, 'host')).toMatch(/^\\\\\.\\pipe\\puddle-[0-9a-f]{48}$/);
    });

    it('checks a home it creates entry by entry, and leaves no marker once it passes', () => {
      const { home } = fixture();
      initialisePrivateHome(home);
      expect(icacls(home)).not.toContain('(I)');
      expect(existsSync(join(home, 'unverified'))).toBe(false);
    });

    it('keeps refusing a shared home holding a link another user could have planted', async () => {
      // A junction to a folder another account controls, made while the home was open.
      const { parent, home } = fixture();
      grant(parent, '*S-1-5-11:(OI)(CI)M');
      const theirs = join(parent, 'theirs');
      mkdirSync(theirs);
      writeFileSync(join(theirs, 'node.exe'), '');
      mkdirSync(join(home, 'bin', 'versions'), { recursive: true });
      symlinkSync(theirs, join(home, 'bin', 'versions', '1.2.3'), 'junction');
      expect(() => initialisePrivateHome(home)).toThrow(/versions\\1\.2\.3, which is a link/);
      // Repaired meanwhile, so nothing else gets in; still refused by every later process.
      expect(icacls(home)).not.toMatch(/\(M\)/);
      expect(() => initialisePrivateHome(home)).toThrow('which is a link');
      expect(() => ipcPath(home, 'host')).toThrow('which is a link');
      expect(existsSync(join(home, 'ipc-key'))).toBe(false);
      // What else was opened while it was shared is unknown, so removing the link is not enough.
      rmSync(join(home, 'bin', 'versions', '1.2.3'));
      vi.resetModules();
      const later = await import('../../src/node/security.js');
      expect(() => later.initialisePrivateHome(home)).toThrow('move the home aside');
      expect(existsSync(join(home, 'unverified'))).toBe(true);
    });

    it('refuses a shared home whose keys others could read, in every later process', async () => {
      const { parent, home } = fixture();
      grant(parent, '*S-1-5-11:(OI)(CI)M');
      mkdirSync(home);
      writeFileSync(join(home, 'ipc-key'), 'a'.repeat(64));
      writeFileSync(join(home, 'ipc-nonce'), 'b'.repeat(32));
      expect(() => initialisePrivateHome(home)).toThrow('was shared with other users');
      expect(icacls(home)).not.toMatch(/\(M\)/);
      vi.resetModules();
      const later = await import('../../src/node/security.js');
      expect(() => later.initialisePrivateHome(home)).toThrow('move the home aside');
      expect(() => later.ipcPath(home, 'host')).toThrow('move the home aside');
      // Nothing in it is used: the keys are left as found.
      expect(readFileSync(join(home, 'ipc-key'), 'utf8')).toBe('a'.repeat(64));
    });

    it('restricts a shared home at once while its daemon, a runtime owner or a connector runs', async () => {
      // Each process checks a home once: fresh module instances play later processes.
      const fresh = async () => {
        vi.resetModules();
        return import('../../src/node/security.js');
      };
      const runtime = '0b7d5f3e-2a4c-4e6b-9d1f-3c5a7e9b1d2f';
      const profile = '0123456789';
      for (const scope of ['host', `runtime:${runtime}`, `remote-write-${profile}`]) {
        const { home } = fixture();
        const first = await fresh();
        // Created by Puddle, so owner-only whatever the temporary folder grants.
        first.initialisePrivateHome(home);
        mkdirSync(join(home, 'runtimes', runtime), { recursive: true });
        mkdirSync(join(home, 'remote', 'profiles', profile), { recursive: true });
        const served = first.ipcPath(home, scope);
        const owner = await first.listenPrivate(served, (socket) => socket.end());
        grant(home, '*S-1-5-11:(OI)(CI)M');
        try {
          const second = await fresh();
          expect(() => second.initialisePrivateHome(home)).toThrow(
            'stop any Puddle running from it',
          );
          // Whatever serves a pipe of the home, nobody else can open it any more.
          expect(icacls(home)).not.toMatch(/\(M\)/);
        } finally {
          await new Promise<void>((resolve) => owner.close(() => resolve()));
        }
        const third = await fresh();
        expect(() => third.initialisePrivateHome(home)).toThrow('move the home aside');
      }
    });
  });

  it('names the same pipes for every spelling of the home', () => {
    const { home } = fixture();
    const host = ipcPath(home, 'host');
    // The daemon canonicalises its home; a CLI passes PUDDLE_HOME as typed.
    expect(ipcPath(home[0]!.toLowerCase() + home.slice(1), 'host')).toBe(host);
    expect(ipcPath(home.toUpperCase(), 'host')).toBe(host);
    expect(ipcPath(home.replaceAll('\\', '/'), 'host')).toBe(host);
    expect(ipcPath(`${home}\\`, 'host')).toBe(host);
  });

  it('renames every pipe of the home once its nonce is rotated', async () => {
    const { home } = fixture();
    const host = ipcPath(home, 'host');
    const install = ipcPath(home, 'install');
    await rotateIpcNonce(home);
    expect(ipcPath(home, 'host')).not.toBe(host);
    expect(ipcPath(home, 'install')).not.toBe(install);
    expect(readFileSync(join(home, 'ipc-nonce'), 'utf8')).toMatch(/^[0-9a-f]{32}$/);
    expect(readdirSync(home).filter((name) => name.endsWith('.tmp'))).toEqual([]);
  });

  describe('beside a runtime pipe that is served', () => {
    const runtime = '0b7d5f3e-2a4c-4e6b-9d1f-3c5a7e9b1d2f';
    /** A home with a stopped or running runtime whose pipe name a test server now serves. */
    const serving = async (
      behaviour: RuntimePipeBehaviour,
      run: (home: string, served: string) => Promise<void>,
    ) => {
      const { home } = fixture();
      mkdirSync(join(home, 'runtimes', runtime), { recursive: true });
      const served = ipcPath(home, `runtime:${runtime}`);
      const server = await runtimePipeServer(home, runtime, behaviour);
      try {
        await run(home, served);
      } finally {
        await server.close();
      }
    };

    it.each<RuntimePipeBehaviour>(['wrong-proof', 'error', 'garbage'])(
      'renames the pipes away from a squatter on a stopped runtime’s name (%s)',
      async (behaviour) => {
        await serving(behaviour, async (home, served) => {
          // Whoever answers without the home's proof cannot read the home.
          await rotateIpcNonce(home);
          expect(ipcPath(home, `runtime:${runtime}`)).not.toBe(served);
        });
      },
    );

    it('keeps the nonce while the runtime’s owner proves it serves the pipe, which it could not follow', async () => {
      await serving('prove', async (home, served) => {
        await expect(rotateIpcNonce(home)).rejects.toThrow('1 runtime owner serves its pipe');
        expect(ipcPath(home, `runtime:${runtime}`)).toBe(served);
      });
    });

    it('keeps the nonce when the server does not answer, or the probe fails', async () => {
      await serving('silent', async (home, served) => {
        await expect(
          rotateIpcNonce(home, { prove: (at, id) => proveRuntimePipe(at, id, 300) }),
        ).rejects.toThrow('cannot tell whether a runtime owner serves');
        await expect(
          rotateIpcNonce(home, { prove: () => Promise.reject(new Error('probe failed')) }),
        ).rejects.toThrow('probe failed');
        expect(ipcPath(home, `runtime:${runtime}`)).toBe(served);
      });
      await serving('close', async (home, served) => {
        // An owner at its connection limit closes at once: not a squatter.
        await expect(rotateIpcNonce(home)).rejects.toThrow('does not answer on its pipe');
        expect(ipcPath(home, `runtime:${runtime}`)).toBe(served);
      });
    });
  });

  it('reads the SID this process runs as', { timeout: 60_000 }, async () => {
    expect(await windowsProcessOwnerSid(process.pid)).toBe(currentWindowsUserSid());
  });

  it.each(['', '\\'])('refuses a junction as the home (suffix %j)', (suffix) => {
    const { parent, home } = fixture();
    const target = join(parent, 'target');
    mkdirSync(target);
    symlinkSync(target, home, 'junction');
    expect(() => initialisePrivateHome(home + suffix)).toThrow('symbolic link or junction');
    expect(readdirSync(target)).toEqual([]);
  });

  it('names each pipe by an HMAC that a visible name cannot be traced through', () => {
    const { home } = fixture();
    const host = ipcPath(home, 'host');
    const key = readFileSync(join(home, 'ipc-key'), 'utf8');
    const nonce = readFileSync(join(home, 'ipc-nonce'), 'utf8');
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(nonce).toMatch(/^[0-9a-f]{32}$/);
    expect(host).toMatch(/^\\\\\.\\pipe\\puddle-[0-9a-f]{48}$/);
    // CLI and daemon compute the same name.
    expect(ipcPath(home, 'host')).toBe(host);
    // Neither secret appears, so the install lock's name says nothing of the daemon's.
    const install = ipcPath(home, 'install');
    for (const name of [host, install]) {
      expect(name).not.toContain(nonce);
      expect(name).not.toContain(key.slice(0, 16));
    }
    expect(install).not.toBe(host);
    expect(ipcPath(fixture().home, 'host')).not.toBe(host);
  });

  it('refuses a malformed or redirected nonce', () => {
    const { parent, home } = fixture();
    mkdirSync(home);
    writeFileSync(join(home, 'ipc-nonce'), 'not-hex');
    expect(() => ipcPath(home, 'host')).toThrow('nonce is malformed');
    rmSync(join(home, 'ipc-nonce'));
    mkdirSync(join(parent, 'elsewhere'));
    symlinkSync(join(parent, 'elsewhere'), join(home, 'ipc-nonce'), 'junction');
    expect(() => ipcPath(home, 'host')).toThrow('must be a regular file');
  });

  it('reports an already-served pipe as an active control socket', async () => {
    const { home } = fixture();
    const path = ipcPath(home, 'host');
    const server = await listenPrivate(path, (socket) => socket.end());
    try {
      await expect(listenPrivate(path, () => {})).rejects.toThrow('already active');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  });

  it('replaces private JSON while another process briefly holds the target open', async () => {
    const { home } = fixture();
    initialisePrivateHome(home);
    const target = join(home, 'state.json');
    atomicPrivateJson(target, { version: 1 });
    const holder = spawn(
      process.execPath,
      [
        '-e',
        `const fs = require('node:fs'); const fd = fs.openSync(${JSON.stringify(target)}, 'r');` +
          `process.stdout.write('open'); setTimeout(() => fs.closeSync(fd), 300);`,
      ],
      { stdio: ['ignore', 'pipe', 'inherit'], windowsHide: true },
    );
    await new Promise((resolve) => holder.stdout.once('data', resolve));
    atomicPrivateJson(target, { version: 2 });
    expect(readPrivateJson(target)).toEqual({ version: 2 });
    expect(readdirSync(home).filter((name) => name.endsWith('.tmp'))).toEqual([]);
    await new Promise((resolve) => holder.once('exit', resolve));
    expect(existsSync(target)).toBe(true);
  });
});
