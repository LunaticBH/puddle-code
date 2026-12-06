import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AgentAdapter } from '../../../src/agents/adapter.js';
import { carryClaudeAccountState } from '../../../src/agents/claude-code/carry.js';
import type { RuntimeLauncher } from '../../../src/runtime/lifecycle/launcher.js';
import type { NoticeEvent } from '../../../src/sessions/service.js';
import { fakeAdapter, fixture } from '../../helpers/daemon-fixtures.js';

const REF = '0f1e2d3c-4b5a-4968-8776-655443322110';
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
});

/**
 * An exited session on the fake agent, whose adapter carries Claude's task
 * list layout, ready to migrate to a second logged-in account.
 */
async function setup() {
  const adapter: AgentAdapter = {
    ...fakeAdapter(),
    migrateSession: async () => {},
    carryAccountState: carryClaudeAccountState,
  };
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const f = fixture({ adapter, runtimeLauncher: { launch } as unknown as RuntimeLauncher });
  fixtures.push(f);
  const dir = f.paths.accountConfigDir(f.ids.profile, 'fake', 'other');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'creds.json'), '{}');
  const target = f.stores.accounts.create({
    profile_id: f.ids.profile,
    agent_type: 'fake',
    label: 'other',
    config_dir: dir,
    skip_permissions_default: false,
  });
  const session = await f.service.create({
    project_id: f.ids.project,
    account_id: f.ids.account,
    title: 'work',
    separate_branch: false,
    separate_worktree: false,
  });
  f.stores.sessions.setAgentSessionRef(session.id, REF);
  f.stores.sessions.setStatus(session.id, 'exited');
  launch.mockClear();
  const source = f.stores.accounts.get(f.ids.account);
  const list = join(source.config_dir, 'tasks', REF);
  mkdirSync(list, { recursive: true });
  writeFileSync(join(list, '1.json'), '{"id":"1","status":"in_progress"}');
  const notices: NoticeEvent[] = [];
  f.service.on('notice', (notice: NoticeEvent) => notices.push(notice));
  return { f, session, target, list, launch, notices };
}

describe('task carry-over on migration', () => {
  it("copies the session's task list into the target account before the resume", async () => {
    const { f, session, target, list, launch } = await setup();
    launch.mockImplementation(async () => {
      expect(readdirSync(join(target.config_dir, 'tasks', REF))).toEqual(['1.json']);
    });
    await f.service.migrate(session.id, target.id);
    expect(launch).toHaveBeenCalledOnce();
    expect(readFileSync(join(target.config_dir, 'tasks', REF, '1.json'), 'utf8')).toBe(
      '{"id":"1","status":"in_progress"}',
    );
    expect(readdirSync(list)).toEqual(['1.json']);
    expect(f.service.get(session.id).account_id).toBe(target.id);
  });

  it('warns once and still moves the session when the list cannot be carried', async () => {
    const { f, session, target, notices } = await setup();
    const copy = join(target.config_dir, 'tasks', REF);
    mkdirSync(copy, { recursive: true });
    writeFileSync(join(copy, '4.json'), '{"id":"4"}');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      await f.service.migrate(session.id, target.id);
    } finally {
      warn.mockRestore();
    }
    expect(f.service.get(session.id).account_id).toBe(target.id);
    expect(readdirSync(copy)).toEqual(['4.json']);
    const carry = notices.filter((notice) => notice.title === 'Task list not carried over');
    expect(carry).toHaveLength(1);
    expect(carry[0]).toMatchObject({ level: 'warning', session: session.id });
    expect(carry[0]!.detail).toContain("'personal'");
  });

  it('brings back the list as the other account left it after a round trip', async () => {
    const { f, session, target, list } = await setup();
    writeFileSync(join(list, '2.json'), '{"id":"2","status":"pending"}');
    await f.service.migrate(session.id, target.id);
    const copy = join(target.config_dir, 'tasks', REF);
    rmSync(join(copy, '2.json'));
    writeFileSync(join(copy, '3.json'), '{"id":"3"}');
    f.stores.sessions.setStatus(session.id, 'exited');
    await f.service.migrate(session.id, f.ids.account);
    expect(f.service.get(session.id).account_id).toBe(f.ids.account);
    expect(readdirSync(list).sort()).toEqual(['1.json', '3.json']);
  });

  it('removes the copy again when the launch fails before admission', async () => {
    const { f, session, target, launch } = await setup();
    launch.mockRejectedValue(new Error('launch refused'));
    await expect(f.service.migrate(session.id, target.id)).rejects.toThrow();
    expect(f.service.get(session.id).account_id).toBe(f.ids.account);
    expect(readdirSync(target.config_dir)).not.toContain('tasks');
  });
});
