import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { stripVTControlCharacters } from 'node:util';
import { afterEach, describe, expect, it } from 'vitest';
import { fixture, waitFor } from '../helpers/daemon-fixtures.js';
import { stopPtysAfterFile } from '../helpers/process-guard.js';

/**
 * Windows terminals start PowerShell with Puddle's hook, and a PowerShell host
 * in ConstrainedLanguage mode is refused through spawn_failed before any PTY
 * or runtime launch. A one-shot command terminal runs through the inline Node
 * wrapper and is refused before its session row exists. The Windows platform
 * is injected, so the refusals run on every OS: none of them spawns anything.
 * The run case needs a real ConPTY and Windows PowerShell, so Windows only.
 */
describe('Windows terminal refusals', () => {
  const temporary: string[] = [];
  afterEach(() => {
    for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
  });

  function windowsFixture(mode: string) {
    const probed: string[] = [];
    const f = fixture({
      platform: 'win32',
      powershellLanguage: async (shell) => {
        probed.push(shell);
        return mode;
      },
    });
    stopPtysAfterFile(f.ptys);
    return { f, probed };
  }

  /** A fixture whose language probes wait until the test answers them. */
  function heldProbeFixture() {
    const pending: Array<{ resolve: (mode: string) => void; reject: (error: Error) => void }> = [];
    const f = fixture({
      platform: 'win32',
      powershellLanguage: () =>
        new Promise<string>((resolve, reject) => pending.push({ resolve, reject })),
    });
    stopPtysAfterFile(f.ptys);
    return { f, pending };
  }

  async function until(condition: () => boolean): Promise<void> {
    const deadline = Date.now() + 5000;
    while (!condition()) {
      if (Date.now() > deadline) throw new Error('condition not reached');
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
  }

  function spawnFailures(f: ReturnType<typeof fixture>, id: string): string[] {
    return f.stores.events
      .list(id)
      .filter((event) => event.type === 'spawn_failed')
      .map((event) => String((event.payload as { message?: unknown }).message));
  }

  it('refuses a command terminal on a ConstrainedLanguage host without creating a session', async () => {
    const { f, probed } = windowsFixture('ConstrainedLanguage');
    const before = f.service.list().map((session) => session.id);
    await expect(
      f.service.createCommandTerminal(
        { project_id: f.ids.project, kind: 'terminal' },
        { cwd: f.paths.home, commands: [{ file: 'node', args: ['--version'] }] },
      ),
    ).rejects.toMatchObject({
      code: 'spawn_failed',
      message: expect.stringContaining('ConstrainedLanguage'),
    });
    // No exited "Run <file>" row is left behind, so none can resume as a shell.
    expect(f.service.list().map((session) => session.id)).toEqual(before);
    expect(probed).toHaveLength(1);
  });

  it('refuses a command cmd.exe cannot carry without creating a session', async () => {
    const { f } = windowsFixture('FullLanguage');
    const bin = mkdtempSync(join(tmpdir(), 'puddle-command-terminal-'));
    temporary.push(bin);
    writeFileSync(join(bin, 'build.bat'), '@echo off\r\n');
    const before = f.service.list().map((session) => session.id);
    await expect(
      f.service.createCommandTerminal(
        { project_id: f.ids.project, kind: 'terminal' },
        { cwd: bin, commands: [{ file: join(bin, 'build.bat'), args: ['100%'] }] },
      ),
    ).rejects.toMatchObject({ code: 'spawn_failed', message: expect.stringContaining('cmd.exe') });
    expect(f.service.list().map((session) => session.id)).toEqual(before);
  });

  it.runIf(process.platform === 'win32')(
    'runs a command terminal, reports its status and hands over to the session shell',
    async () => {
      const { f } = windowsFixture('FullLanguage');
      const session = await f.service.createCommandTerminal(
        { project_id: f.ids.project, kind: 'terminal' },
        {
          cwd: f.repoPath,
          commands: [{ file: process.execPath, args: ['-e', "console.log('RUN_' + 'READY')"] }],
        },
      );
      const output = () => stripVTControlCharacters(f.logs.readTail(session.id, 'agent'));
      await waitFor(() => output().includes('[Process exited with status 0]'));
      expect(output().indexOf('RUN_READY')).toBeGreaterThan(-1);
      expect(output().indexOf('RUN_READY')).toBeLessThan(
        output().indexOf('[Process exited with status 0]'),
      );
      f.ptys.write(session.id, 'agent', "Write-Output ('SHELL_' + 'READY')\r");
      await waitFor(() => output().includes('SHELL_READY'));
      await f.service.kill(session.id);
    },
  );

  it('refuses a PowerShell host in ConstrainedLanguage mode before spawning', async () => {
    const { f, probed } = windowsFixture('ConstrainedLanguage');
    const before = new Set(f.service.list().map((session) => session.id));
    await expect(
      f.service.create({ project_id: f.ids.project, kind: 'terminal' }),
    ).rejects.toMatchObject({ code: 'spawn_failed' });
    const [created] = f.service.list().filter((session) => !before.has(session.id));
    expect(created).toBeDefined();
    expect(f.service.get(created!.id).status).toBe('exited');
    expect(spawnFailures(f, created!.id).join('\n')).toContain('ConstrainedLanguage');
    expect(f.ptys.has(created!.id, 'agent')).toBe(false);
    expect(probed).toHaveLength(1);
    expect(probed[0]).toMatch(/(?:pwsh|powershell)\.exe$/i);
  });

  it('does not launch a terminal archived while its shell was being checked', async () => {
    const { f, pending } = heldProbeFixture();
    const before = new Set(f.service.list().map((session) => session.id));
    const creation = f.service.create({ project_id: f.ids.project, kind: 'terminal' });
    creation.catch(() => undefined);
    await until(() => pending.length === 1);
    const [created] = f.service.list().filter((session) => !before.has(session.id));
    expect(created).toBeDefined();
    await f.service.archive(created!.id);
    pending[0]!.resolve('FullLanguage');
    await expect(creation).rejects.toMatchObject({ code: 'session_changed' });
    expect(f.service.get(created!.id).status).toBe('archived');
    expect(f.ptys.liveTerms(created!.id)).toEqual([]);
  });

  it('does not open a shell in a session archived while its shell was being checked', async () => {
    const { f, pending } = heldProbeFixture();
    const before = new Set(f.service.list().map((session) => session.id));
    // Both probe attempts fail: the session is created, refused and exited,
    // and nothing is cached, so the next launch probes again.
    const creation = f.service.create({ project_id: f.ids.project, kind: 'terminal' });
    creation.catch(() => undefined);
    await until(() => pending.length === 1);
    pending[0]!.reject(new Error('timed out'));
    await until(() => pending.length === 2);
    pending[1]!.reject(new Error('timed out'));
    await expect(creation).rejects.toMatchObject({ code: 'spawn_failed' });
    const [created] = f.service.list().filter((session) => !before.has(session.id));
    expect(f.service.get(created!.id).status).toBe('exited');

    const shell = f.service.spawnShell(created!.id);
    shell.catch(() => undefined);
    await until(() => pending.length === 3);
    await f.service.archive(created!.id);
    pending[2]!.resolve('FullLanguage');
    await expect(shell).rejects.toMatchObject({ code: 'session_archived' });
    expect(f.ptys.liveTerms(created!.id)).toEqual([]);
  });
});
