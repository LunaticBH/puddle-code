import { describe, expect, it } from 'vitest';
import { fixture } from '../helpers/daemon-fixtures.js';
import { stopPtysAfterFile } from '../helpers/process-guard.js';

/**
 * Windows terminals start PowerShell with Puddle's hook. Command terminals
 * stay refused until stage 3 of the Windows port, and a PowerShell host in
 * ConstrainedLanguage mode is refused, both through spawn_failed and before
 * any PTY or runtime launch. The Windows platform is injected, so this runs on
 * every OS: neither refusal spawns anything.
 */
describe('Windows terminal refusals', () => {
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

  it('refuses a command terminal, naming stage 3, without creating a session', async () => {
    const { f, probed } = windowsFixture('FullLanguage');
    const before = f.service.list().map((session) => session.id);
    await expect(
      f.service.createCommandTerminal(
        { project_id: f.ids.project, kind: 'terminal' },
        { cwd: f.paths.home, commands: [{ file: 'node', args: ['--version'] }] },
      ),
    ).rejects.toMatchObject({
      code: 'spawn_failed',
      message: expect.stringContaining(
        'Command terminals are not available on Windows hosts until stage 3',
      ),
    });
    // No exited "Run <file>" row is left behind, so none can resume as a shell.
    expect(f.service.list().map((session) => session.id)).toEqual(before);
    // Refused before the shell is even considered.
    expect(probed).toEqual([]);
  });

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
