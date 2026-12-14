import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import { antigravity } from '../../../src/agents/antigravity/index.js';
import { accountUsageReads } from '../../../src/agents/accounts/usage-reads.js';
import { ApiError } from '../../../src/http/errors.js';
import type { PuddlangStore } from '../../../src/puddlang/store.js';
import { PuddlangService } from '../../../src/puddlang/service.js';
import {
  TranscriptService,
  TranscriptServiceError,
} from '../../../src/sessions/transcript/service.js';
import { fixture, type Fixture } from '../../helpers/daemon-fixtures.js';

/**
 * What Antigravity does not offer in Puddle yet (K23), each refused by the
 * core because the adapter leaves the hook out, as for any agent without it:
 * the chat view, puddlang control, usage reading, shared profile config, and
 * moving a session to another account. K24 gives the adapter headless turns,
 * but only a programme asks a headless session, so without puddlang control
 * the core still refuses to open one. No agent is started: session rows are
 * written directly.
 */
const fixtures: Fixture[] = [];
afterEach(() => {
  for (const fx of fixtures.splice(0)) {
    fx.service.beginShutdown();
    fx.onboarding.dispose();
  }
});

function setup(): Fixture {
  const fx = fixture({
    // Node stands in for agy so the install guard passes; nothing is launched.
    adapter: { ...antigravity, binary: 'node', checkLoggedIn: async () => true },
  });
  fixtures.push(fx);
  return fx;
}

function agentSession(fx: Fixture, accountId: number, ref: string | null = null) {
  const row = fx.stores.sessions.create({
    id: randomUUID(),
    project_id: fx.ids.project,
    account_id: accountId,
    worktree_path: fx.repoPath,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    branch_owned: false,
    kind: 'agent',
    agent_type: 'antigravity',
    agent_mode: 'interactive',
    title: null,
    skip_permissions: false,
  });
  fx.stores.sessions.setStatus(row.id, 'exited');
  if (ref !== null) fx.stores.sessions.setAgentSessionRef(row.id, ref);
  return fx.stores.sessions.get(row.id);
}

async function refusal(promise: Promise<unknown>): Promise<ApiError> {
  const error = await promise.then(
    () => null,
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(ApiError);
  return error as ApiError;
}

describe('what Antigravity does not offer (K23)', () => {
  it('leaves out every hook of a feature it does not have', () => {
    expect(antigravity.scriptedTurns).toBeUndefined();
    // K24: its headless launch exists (headless.test.ts), and stays unreachable below.
    expect(antigravity.chatTranscript).toBeUndefined();
    expect(antigravity.usageStats).toBeUndefined();
    expect(antigravity.readSubscriptionUsage).toBeUndefined();
    expect(antigravity.sharedConfig).toBeUndefined();
    expect(antigravity.conversationShare).toBeUndefined();
    expect(antigravity.migrateSession).toBeUndefined();
    expect(antigravity.importConfigDir).toBeUndefined();
    expect(antigravity.capabilities.migratableSessions).toBe(false);
  });

  it('refuses a headless session before anything is written, though it has headless turns (K24)', async () => {
    expect(antigravity.prepareHeadlessLaunch).toBeDefined();
    const fx = setup();
    const error = await refusal(
      fx.service.create({ project_id: fx.ids.project, account_id: fx.ids.account }, 'headless'),
    );
    expect(error.code).toBe('agent_mode');
    expect(error.message).toBe('Antigravity does not support headless mode');
    expect(fx.stores.sessions.list({ project_id: fx.ids.project })).toEqual([]);
  });

  it('tells puddlang programmes it has neither interactive nor headless control', () => {
    const fx = setup();
    const service = new PuddlangService(
      { reconcile() {} } as unknown as PuddlangStore,
      {
        ...fx.stores,
        adapters: fx.adapters,
      } as unknown as ConstructorParameters<typeof PuddlangService>[1],
    );
    expect(service.context(fx.ids.profile).agents).toEqual([
      { id: 'antigravity', scripted_turns: false, modes: [] },
    ]);
  });

  it('has no chat view to read', async () => {
    const fx = setup();
    const session = agentSession(fx, fx.ids.account, '1d6b7f0e-0000-4000-8000-000000000001');
    const transcripts = new TranscriptService({
      sessions: fx.stores.sessions,
      accounts: fx.stores.accounts,
      adapters: fx.adapters,
      events: fx.stores.events,
      profilesDir: fx.paths.profilesDir,
    });
    const error = await transcripts.page(session.id, {}).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(TranscriptServiceError);
    expect((error as TranscriptServiceError).code).toBe('transcript_unsupported');
  });

  it('reads no usage and has no shared profile config', async () => {
    const fx = setup();
    const account: Account = { ...fx.stores.accounts.get(fx.ids.account), logged_in: true };
    const usage = accountUsageReads({
      accounts: fx.stores.accounts,
      profiles: fx.stores.profiles,
      paths: fx.paths,
      historyFirstWaitMs: 0,
    });
    expect(await usage.history(antigravity, account)).toEqual({ value: null });
    expect(usage.subscription(antigravity, account)).toEqual({ subscription: null });
    expect(await fx.sharedConfig.inspectAccount(account)).toBeNull();
  });

  it('never moves a session to another account, even one that got past the rule', async () => {
    const fx = setup();
    const session = agentSession(fx, fx.ids.account, '1d6b7f0e-0000-4000-8000-000000000001');
    // Its own account: the only one the rule allows.
    expect((await refusal(fx.service.migrate(session.id, fx.ids.account))).code).toBe(
      'same_account',
    );
    // A second row written past the route, as only a hand-edited database could hold.
    const dir = fx.paths.accountConfigDir(fx.ids.profile, 'antigravity', 'second');
    mkdirSync(dir, { recursive: true });
    const second = fx.stores.accounts.create({
      profile_id: fx.ids.profile,
      agent_type: 'antigravity',
      label: 'second',
      config_dir: dir,
      skip_permissions_default: false,
    });
    const error = await refusal(fx.service.migrate(session.id, second.id));
    expect(error.code).toBe('migration_unsupported');
    expect(fx.stores.sessions.get(session.id).account_id).toBe(fx.ids.account);
  });
});
