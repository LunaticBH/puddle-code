import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { fakeAdapter, fixture, waitFor } from '../helpers/daemon-fixtures.js';

// K25: an agent whose resume keeps the permissions its conversation saved
// (Codex 0.154+) cannot honour "continuing with prompts on". Its adapter says
// why, and the resume is refused before anything is written or launched.

/** A config dir carrying the fake adapter's logged-in marker. */
function credsDir(label: string): string {
  const dir = mkdtempSync(join(tmpdir(), `puddle-cfg-${label}-`));
  writeFileSync(join(dir, 'creds.json'), '{}');
  return dir;
}

async function skipSession(adapter: AgentAdapter) {
  const f = fixture({ adapter });
  f.stores.profiles.patchSettings(f.ids.profile, { allowSkipPermissions: true });
  const account = f.stores.accounts.create({
    profile_id: f.ids.profile,
    agent_type: 'fake',
    label: 'yolo',
    config_dir: credsDir('yolo'),
    skip_permissions_default: true,
  });
  const session = await f.service.create({
    project_id: f.ids.project,
    account_id: account.id,
    title: 'gated',
    skip_permissions: true,
  });
  await waitFor(() => f.logs.readTail(session.id, 'agent').includes('skip=true'));
  await f.service.kill(session.id);
  return { f, session };
}

describe('a resume that would turn skip-permissions off', () => {
  it('is refused with the adapter’s reason, before anything is written or launched', async () => {
    const refusal = vi.fn(async () => 'This agent keeps the permissions it saved.');
    const { f, session } = await skipSession({ ...fakeAdapter(), promptsRestoreRefusal: refusal });
    const notices: unknown[] = [];
    f.service.on('notice', (notice) => notices.push(notice));
    const before = f.stores.events.list(session.id).length;
    f.stores.profiles.patchSettings(f.ids.profile, { allowSkipPermissions: false });

    await expect(f.service.resume(session.id)).rejects.toMatchObject({
      status: 409,
      code: 'skip_downgrade_unsupported',
      message: 'This agent keeps the permissions it saved.',
    });
    expect(refusal).toHaveBeenCalledOnce();
    const after = f.service.get(session.id);
    expect(after.skip_permissions).toBe(true);
    expect(after.status).toBe('exited');
    expect(f.stores.events.list(session.id).length).toBe(before);
    expect(notices).toEqual([]);
    expect(f.logs.readTail(session.id, 'agent')).not.toContain('no longer permitted');
  });

  it('continues with prompts on, and says so, when the adapter can restore them', async () => {
    const refusal = vi.fn(async () => null);
    const { f, session } = await skipSession({ ...fakeAdapter(), promptsRestoreRefusal: refusal });
    f.stores.profiles.patchSettings(f.ids.profile, { allowSkipPermissions: false });

    const resumed = await f.service.resume(session.id);
    expect(refusal).toHaveBeenCalledOnce();
    expect(resumed.skip_permissions).toBe(false);
    await waitFor(() => f.logs.readTail(session.id, 'agent').includes('skip=false'));
    expect(f.logs.readTail(session.id, 'agent')).toContain('skip-permissions no longer permitted');
    await f.service.kill(session.id);
  });

  it('is never asked about while skip-permissions stays permitted', async () => {
    const refusal = vi.fn(async () => 'never shown');
    const { f, session } = await skipSession({ ...fakeAdapter(), promptsRestoreRefusal: refusal });

    const resumed = await f.service.resume(session.id);
    expect(refusal).not.toHaveBeenCalled();
    expect(resumed.skip_permissions).toBe(true);
    await f.service.kill(session.id);
  });
});
