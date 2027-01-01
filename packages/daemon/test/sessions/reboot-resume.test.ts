import { randomUUID } from 'node:crypto';
import { mkdirSync, realpathSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { RUNTIME_PROTOCOL_VERSION } from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { AutoContinueStore } from '../../src/db/stores/auto-continue.js';
import { PASSIVE_EVENTS } from '../../src/db/stores/auto-continue-redecisions.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { runBootPass } from '../../src/sessions/restart/boot-pass.js';
import {
  disposeFixture,
  fakeAdapter,
  fixture,
  fixtureDatabase,
} from '../helpers/daemon-fixtures.js';

/**
 * Upstream's reboot recovery (migration 056) beside the fork's account switch
 * and kept continue message. The reconciler marks a runtime, and boot consumes
 * each mark once before it resumes the placement. These tests run that boot
 * pass (`daemon.ts`) against the real stores and session service, with a fake
 * agent and a fake launcher, and injected boot ids.
 */
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) disposeFixture(f);
});

const OLD_BOOT = randomUUID();
const NEW_BOOT = randomUUID();

function setup(adapter: AgentAdapter = fakeAdapter()) {
  const launch = vi.fn<RuntimeLauncher['launch']>(async (_session, _command, opts = {}) => {
    opts.beforeLaunch?.({} as Parameters<NonNullable<typeof opts.beforeLaunch>>[0]);
    opts.beforeIntent?.();
    return undefined as unknown as Awaited<ReturnType<RuntimeLauncher['launch']>>;
  });
  const f = fixture({
    adapter,
    runtimeLauncher: {
      launch,
      freshRefsSupported: () => true,
      launchOptionsSupported: () => true,
    } as unknown as RuntimeLauncher,
  });
  fixtures.push(f);
  const source = f.stores.accounts.get(f.ids.account);
  const targetDir = join(source.config_dir, '..', 'work');
  mkdirSync(targetDir, { recursive: true });
  writeFileSync(join(targetDir, 'creds.json'), '{}');
  const target = f.stores.accounts.create({
    profile_id: f.ids.profile,
    agent_type: source.agent_type,
    label: 'work',
    config_dir: targetDir,
    skip_permissions_default: false,
  });
  return { f, launch, source, target };
}

/** A placement that ran once, on the source account, and is now interrupted. */
async function placement(f: ReturnType<typeof setup>['f']) {
  const session = await f.service.create({
    project_id: f.ids.project,
    account_id: f.ids.account,
    separate_branch: false,
    separate_worktree: false,
  });
  f.stores.sessions.setAgentSessionRef(session.id, 'chat-ref');
  f.stores.sessions.setStatus(session.id, 'interrupted');
  return f.stores.sessions.get(session.id);
}

/**
 * A runtime of the placement on the account it holds now, ended as a reboot
 * leaves it. `marked` is the reconciler's mark. The stores take it even with a
 * stop request, which the reconciler never marks, so boot is checked too.
 */
function runtime(
  f: ReturnType<typeof setup>['f'],
  sessionId: string,
  marked: boolean,
  stopped = false,
) {
  const session = f.stores.sessions.get(sessionId);
  const project = f.stores.projects.get(session.project_id);
  const binding = f.stores.runtimes.prepare({
    identity: {
      runtime_id: randomUUID(),
      incarnation: randomUUID(),
      launch_id: randomUUID(),
      profile_id: project.profile_id,
      project_id: project.id,
      session_id: session.id,
      canonical_worktree_path: realpathSync(session.worktree_path),
    },
    build: 'runtime-test',
    protocol: RUNTIME_PROTOCOL_VERSION,
    releasePath: realpathSync(session.worktree_path),
  });
  if (stopped)
    f.stores.runtimes.requestStop(binding.runtime_id, session.id, binding.active_segment_id);
  f.stores.runtimes.interrupt(binding.runtime_id, () => {});
  if (marked) f.stores.runtimes.recordRebootResume(binding.runtime_id, OLD_BOOT);
  return f.stores.runtimes.get(binding.runtime_id)!;
}

/** The boot pass of `daemon.ts` (`runBootPass`), with automatic resume on. */
function bootPass(
  f: ReturnType<typeof setup>['f'],
  options: { autoResume?: boolean; interrupted?: string[]; held?: (id: string) => boolean } = {},
) {
  return runBootPass({
    runtimes: f.stores.runtimes,
    service: f.service,
    hostBootId: NEW_BOOT,
    autoResume: options.autoResume ?? true,
    interrupted: options.interrupted ?? [],
    ...(options.held ? { held: options.held } : {}),
    autoResumeIds: () => [],
  });
}

const conversation = (dir: string) => writeFileSync(join(dir, 'conv-chat-ref'), '');

it('resumes a switched session once, on the target account, and never again', async () => {
  const { f, launch, source, target } = setup();
  const session = await placement(f);
  conversation(source.config_dir);
  conversation(target.config_dir);
  // The switch: the source runtime ran on the source account, then the
  // placement moved to the target and its target runtime ran across the reboot.
  const old = runtime(f, session.id, true);
  f.stores.sessions.setAccountId(session.id, target.id);
  const next = runtime(f, session.id, true);
  expect(old.account_id).toBe(source.id);
  expect(next.account_id).toBe(target.id);
  launch.mockClear();

  expect(await bootPass(f)).toEqual([session.id]);
  expect(launch).toHaveBeenCalledTimes(1);
  expect(launch.mock.calls[0]![0]).toBe(session.id);
  expect(launch.mock.calls[0]![2]?.provider?.config_dir).toBe(target.config_dir);
  expect(f.stores.sessions.get(session.id).account_id).toBe(target.id);
  // Both marks are consumed: a second boot pass on the same boot does nothing.
  expect(f.stores.runtimes.rebootResumeCandidates(NEW_BOOT)).toEqual([]);
  expect(await bootPass(f)).toEqual([]);
  expect(launch).toHaveBeenCalledTimes(1);
});

it('never resumes a switch source whose stop was requested', async () => {
  const { f, launch, source, target } = setup();
  const session = await placement(f);
  conversation(source.config_dir);
  // A switch stops its source first (a durable stop request), then moves the
  // account before the target launch. A crash between the two leaves the
  // placement on the target account with no runtime there.
  runtime(f, session.id, true, true);
  f.stores.sessions.setAccountId(session.id, target.id);
  launch.mockClear();

  expect(await bootPass(f)).toEqual([]);
  expect(launch).not.toHaveBeenCalled();
  expect(f.stores.runtimes.rebootResumeCandidates(NEW_BOOT)).toEqual([]);
  expect(f.stores.sessions.get(session.id)).toMatchObject({
    status: 'interrupted',
    account_id: target.id,
  });
});

const prompts = (launch: ReturnType<typeof setup>['launch']) =>
  launch.mock.calls.map((call) => call[2]?.provider?.prompt);

// K26.3 (R1): the boot pass offers the kept message, and the launch's own
// guard consumes it in place of the restart note, exactly as the Resume does.
it('sends a kept continue message once on a reboot resume, in place of the restart note', async () => {
  const { f, launch, source } = setup();
  const session = await placement(f);
  conversation(source.config_dir);
  runtime(f, session.id, true);
  f.stores.sessions.keepContinue(session.id, 'Continue.');
  fixtureDatabase(f).prepare('UPDATE sessions SET unattended = 1 WHERE id = ?').run(session.id);
  launch.mockClear();

  expect(await bootPass(f)).toEqual([session.id]);
  expect(prompts(launch)).toEqual(['Continue.']);
  expect(f.stores.sessions.pendingContinue(session.id)).toBeNull();
  // Not the owner's use: the unattended mark stays.
  expect(f.stores.sessions.unattended(session.id)).toBe(true);
  const resumed = f.stores.events.list(session.id).filter((event) => event.type === 'resumed');
  expect(resumed).toHaveLength(1);
  expect(resumed[0]!.payload).toMatchObject({ prompt_sha256: expect.any(String) });
  // A second boot on the same boot sends nothing.
  expect(await bootPass(f)).toEqual([]);
  expect(launch).toHaveBeenCalledTimes(1);
});

it('sends a kept continue message once on a boot auto-resume', async () => {
  const { f, launch, source } = setup();
  const session = await placement(f);
  conversation(source.config_dir);
  f.stores.sessions.keepContinue(session.id, 'Continue.');
  launch.mockClear();

  expect(await bootPass(f, { interrupted: [session.id] })).toEqual([session.id]);
  expect(prompts(launch)).toEqual(['Continue.']);
  expect(f.stores.sessions.pendingContinue(session.id)).toBeNull();
});

it('keeps the kept continue message when the boot launch is refused', async () => {
  const { f, launch, source } = setup();
  const session = await placement(f);
  conversation(source.config_dir);
  runtime(f, session.id, true);
  f.stores.sessions.keepContinue(session.id, 'Continue.');
  launch.mockReset();
  launch.mockImplementation(async () => {
    throw new Error('refused before intent');
  });

  expect(await bootPass(f)).toEqual([session.id]);
  expect(launch).toHaveBeenCalledTimes(1);
  expect(f.stores.sessions.pendingContinue(session.id)).toBe('Continue.');
});

it('keeps the kept continue message for the Resume when automatic resume is off', async () => {
  const { f, launch, source } = setup();
  const session = await placement(f);
  conversation(source.config_dir);
  runtime(f, session.id, true);
  f.stores.sessions.keepContinue(session.id, 'Continue.');
  launch.mockClear();

  expect(await bootPass(f, { autoResume: false, interrupted: [session.id] })).toEqual([]);
  expect(launch).not.toHaveBeenCalled();
  expect(f.stores.sessions.pendingContinue(session.id)).toBe('Continue.');
  // The owner's Resume then sends it, once.
  await f.service.resume(session.id, { continuePending: true, byOwner: true });
  expect(prompts(launch)).toEqual(['Continue.']);
  expect(f.stores.sessions.pendingContinue(session.id)).toBeNull();
});

// Section 13.8, finding 8: a boot resume that starts a new conversation (K22)
// never sends the message written for the old one, and drops it.
it('drops a kept continue message when the boot resume starts a new conversation', async () => {
  const base = fakeAdapter();
  const { f, launch, source } = setup({
    ...base,
    capabilities: { ...base.capabilities, presetSessionId: true },
    unstartedConversation: async () => 'absent',
  });
  const session = await placement(f);
  conversation(source.config_dir);
  runtime(f, session.id, true);
  f.stores.sessions.keepContinue(session.id, 'Continue.');
  launch.mockClear();

  expect(await bootPass(f)).toEqual([session.id]);
  expect(launch).toHaveBeenCalledTimes(1);
  expect(prompts(launch)).not.toContain('Continue.');
  expect(f.stores.sessions.pendingContinue(session.id)).toBeNull();
});

it('resumes nothing when only an older runtime of the placement was marked', async () => {
  const { f, launch, source, target } = setup();
  const session = await placement(f);
  conversation(source.config_dir);
  runtime(f, session.id, true);
  f.stores.sessions.setAccountId(session.id, target.id);
  // The newer runtime ended without a mark: a natural exit or a stop.
  runtime(f, session.id, false);
  launch.mockClear();

  expect(await bootPass(f)).toEqual([]);
  expect(launch).not.toHaveBeenCalled();
  expect(f.stores.runtimes.rebootResumeCandidates(NEW_BOOT)).toEqual([]);
});

// A Windows reboot loses the owner while its agent runs, so its runtime ends
// interrupted with the reconciler's mark. Its limit counts for automatic
// continue at boot (K26.10), and when nothing decided it the reboot resume is
// the one launch, on the account the placement holds. The new owner then
// leaves the old limit behind.
it('counts a marked limit at boot, and resumes the session once when nothing decided it', async () => {
  const { f, launch, source } = setup();
  const session = await placement(f);
  conversation(source.config_dir);
  const old = runtime(f, session.id, true);
  fixtureDatabase(f)
    .prepare(
      `INSERT INTO runtime_limits (runtime_id, limit_id, session_id, segment_id, source, observed_at)
      VALUES (?, ?, ?, ?, 'hook', ?)`,
    )
    .run(old.runtime_id, 'limit-1', session.id, old.active_segment_id, new Date().toISOString());
  const limits = new AutoContinueStore(fixtureDatabase(f));
  expect(limits.pending().map((row) => row.limitId)).toEqual(['limit-1']);
  expect(limits.pending()[0]).toMatchObject({ rebooted: true });
  expect(limits.rebootUndecided()).toBe(true);
  // Without the mark, a lost owner's limit does not count (K26.2).
  fixtureDatabase(f)
    .prepare('UPDATE runtime_bindings SET reboot_resume_boot_id = NULL WHERE runtime_id = ?')
    .run(old.runtime_id);
  expect(limits.pending()).toEqual([]);
  f.stores.runtimes.recordRebootResume(old.runtime_id, OLD_BOOT);
  launch.mockClear();

  expect(await bootPass(f)).toEqual([session.id]);
  expect(launch).toHaveBeenCalledTimes(1);
  expect(launch.mock.calls[0]![2]?.provider?.config_dir).toBe(source.config_dir);
  expect(limits.pending()).toEqual([]);
  expect(await bootPass(f)).toEqual([]);
  expect(launch).toHaveBeenCalledTimes(1);
});

// K26.9: a second decision that waits for its reset holds the session. No boot
// launch takes it, and its reboot mark stays as the decision's proof.
it('holds a session whose second decision waits for its reset, keeping its mark', async () => {
  const { f, launch, source } = setup();
  const session = await placement(f);
  conversation(source.config_dir);
  const old = runtime(f, session.id, true);
  const store = new AutoContinueStore(fixtureDatabase(f));
  const now = new Date();
  expect(
    store.redecisions.insert(
      {
        runtimeId: old.runtime_id,
        limitId: 'limit-1',
        sessionId: session.id,
        accountId: source.id,
        segmentId: old.active_segment_id!,
        conversationId: null,
        agentSessionRef: 'chat-ref',
        agentModel: null,
        limitModel: null,
        eventMark: store.redecisions.eventMark(session.id),
        resetAt: new Date(now.getTime() + 3_600_000).toISOString(),
        dueAt: new Date(now.getTime() + 3_660_000).toISOString(),
      },
      now,
    ),
  ).toBe(true);
  launch.mockClear();

  const held = (id: string) => store.redecisions.hasPending(id);
  expect(await bootPass(f, { interrupted: [session.id], held })).toEqual([]);
  expect(launch).not.toHaveBeenCalled();
  expect(f.stores.runtimes.rebootResumeCandidates(NEW_BOOT)).toEqual([old.runtime_id]);
  // A second restart before the reset holds it again.
  expect(await bootPass(f, { interrupted: [session.id], held })).toEqual([]);
  expect(launch).not.toHaveBeenCalled();
  // With automatic resume off nothing is held: the mark is consumed unused.
  expect(await bootPass(f, { autoResume: false, held })).toEqual([]);
  expect(f.stores.runtimes.rebootResumeCandidates(NEW_BOOT)).toEqual([]);
  expect(launch).not.toHaveBeenCalled();
});
