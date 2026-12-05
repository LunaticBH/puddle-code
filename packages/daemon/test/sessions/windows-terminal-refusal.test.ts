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

  function spawnFailures(f: ReturnType<typeof fixture>, id: string): string[] {
    return f.stores.events
      .list(id)
      .filter((event) => event.type === 'spawn_failed')
      .map((event) => String((event.payload as { message?: unknown }).message));
  }

  it('refuses a command terminal, naming stage 3', async () => {
    const { f, probed } = windowsFixture('FullLanguage');
    const before = new Set(f.service.list().map((session) => session.id));
    await expect(
      f.service.createCommandTerminal(
        { project_id: f.ids.project, kind: 'terminal' },
        { cwd: f.paths.home, commands: [{ file: 'node', args: ['--version'] }] },
      ),
    ).rejects.toMatchObject({ code: 'spawn_failed' });
    const [created] = f.service.list().filter((session) => !before.has(session.id));
    expect(created).toBeDefined();
    expect(f.service.get(created!.id).status).toBe('exited');
    expect(spawnFailures(f, created!.id).join('\n')).toContain(
      'Command terminals are not available on Windows hosts until stage 3',
    );
    expect(f.ptys.has(created!.id, 'agent')).toBe(false);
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
});
