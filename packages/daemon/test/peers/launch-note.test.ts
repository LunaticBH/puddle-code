import { randomUUID } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_CONCURRENT_TEMPLATE,
  peerStartRequestSchema,
  type RuntimeLaunch,
} from '@puddle/shared';
import type { AgentAdapter, LaunchOpts } from '../../src/agents/adapter.js';
import { interactiveResource } from '../../src/agents/interactive/control.js';
import { PeerLinkStore } from '../../src/db/stores/peer-links.js';
import { peerCreationCaller } from '../../src/peers/creation-caller.js';
import { PeerStarts } from '../../src/peers/start.js';
import { providerLaunchOpts } from '../../src/runtime/execution/agent.js';
import type { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { WINDOWS_PROMPT_BUDGET } from '../../src/sessions/windows-prompt.js';
import {
  disposeFixture,
  fakeAdapter,
  fixture,
  fixtureDatabase,
  type Fixture,
} from '../helpers/daemon-fixtures.js';

/**
 * A peer child starts with no launch prompt (peer agents X37, roadmap 3.14,
 * D29). Managed creation with the private `launchNote: 'omit'` sends no
 * concurrency note: the agent gets no prompt, its interactive control is not
 * held for an initial turn, the Windows preflight measures only the empty
 * text and its history waits for real work. The same creation without the
 * option still sends the profile's note byte for byte, as huddle spawns do,
 * and an interactive peer start on an adapter that declares no
 * `promptlessAsk`, such as Claude Code, passes no option (X40, D35).
 * The session service is the real one, with a recorded runtime launcher.
 */
const fixtures: Fixture[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) disposeFixture(f);
});

function setup(options: { platform?: NodeJS.Platform; id?: string } = {}) {
  const prompts: Array<string | undefined> = [];
  const base = fakeAdapter();
  const adapter: AgentAdapter = {
    ...base,
    ...(options.id !== undefined ? { id: options.id } : {}),
    scriptedTurns: true,
    // The exact channel a peer start checks for. The recorded launcher never calls it.
    prepareLifecycleLaunch: () => Promise.reject(new Error('Not launched in this test')),
    // Only its presence matters here: a launch with no prompt defers history.
    conversationDiscovery: {} as AgentAdapter['conversationDiscovery'],
    launchArgs: (opts: LaunchOpts) => {
      prompts.push(opts.prompt);
      return base.launchArgs(opts);
    },
  } as AgentAdapter;
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const f = fixture({
    adapter,
    platform: options.platform,
    runtimeLauncher: { launch, launchOptionsSupported: () => true } as unknown as RuntimeLauncher,
  });
  fixtures.push(f);
  const links = new PeerLinkStore(fixtureDatabase(f));
  const { sessions } = f.stores;
  const root = randomUUID();
  sessions.create({
    id: root,
    project_id: f.ids.project,
    account_id: f.ids.account,
    worktree_path: f.repoPath,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: adapter.id,
    title: 'Main chat',
    skip_permissions: false,
  });
  const creation = () =>
    peerCreationCaller(links, {
      kind: 'child',
      profileId: f.ids.profile,
      callerSessionId: root,
      pattern: 'delegate',
      access: 'read',
      lifetime: 'caller',
      requestId: randomUUID(),
      intentDigest: 'c'.repeat(64),
    });
  const create = (omit: boolean) =>
    f.service.create(
      {
        project_id: f.ids.project,
        account_id: f.ids.account,
        join_worktree: f.repoPath,
        separate_branch: false,
        separate_worktree: false,
      },
      'interactive',
      undefined,
      creation(),
      omit ? { unattended: true, launchNote: 'omit' } : { unattended: true },
    );
  /** The owner's launch options for the recorded launch, as `RuntimeAgent` builds them. */
  const ownerOpts = (call: number) => {
    const [sessionId, , launchOptions] = launch.mock.calls[call]!;
    return providerLaunchOpts(
      {
        identity: { session_id: sessionId, canonical_worktree_path: f.repoPath },
        provider: launchOptions!.provider,
      } as unknown as RuntimeLaunch,
      adapter,
    );
  };
  /** Whether a control built for that launch is ready once it is bound to a conversation. */
  const readyAfterBind = (call: number) => {
    const resource = interactiveResource(
      {
        args: [],
        opts: ownerOpts(call),
        signalNonce: 'x37-nonce',
        writeInput: () => {},
      } as unknown as Parameters<typeof interactiveResource>[0],
      f.paths.home,
      '\u001b',
    );
    resource.control!.lifecycle('native-ref', false);
    return resource.control!.ready;
  };
  const historyPending = (id: string) => f.stores.sessions.pendingHistoryIds(id).has(id);
  /** A peer start from the root chat, through the real start service (X40). */
  const peerStart = () => {
    f.stores.accounts.setLoggedIn(f.ids.account, true);
    f.stores.accounts.setPeerSettings(f.ids.account, { peer_access: 'full' });
    f.stores.profiles.patchSettings(f.ids.profile, { peerControl: true });
    const starts = new PeerStarts({
      sessions,
      accounts: f.stores.accounts,
      profiles: f.stores.profiles,
      links,
      events: f.stores.events,
      adapters: f.adapters,
      paths: f.paths,
      service: f.service,
    });
    return starts.start(
      { profileId: f.ids.profile, sessionId: root },
      peerStartRequestSchema.parse({ request_id: randomUUID(), account: 'personal' }),
    );
  };
  return { f, prompts, launch, create, ownerOpts, readyAfterBind, historyPending, peerStart };
}

describe('a peer child with no launch note', () => {
  it('gives the agent no prompt and does not hold its control for an initial turn', async () => {
    const t = setup();
    const child = await t.create(true);
    expect(t.prompts).toEqual([undefined]);
    expect(t.launch.mock.calls[0]![2]!.provider).not.toHaveProperty('prompt');
    expect(t.ownerOpts(0)).not.toHaveProperty('prompt');
    expect(t.readyAfterBind(0)).toBe(true);
    expect(t.historyPending(child.id)).toBe(true);
  });

  it('measures only the empty text on a Windows host', async () => {
    const t = setup({ platform: 'win32' });
    // A note no Windows command line could carry.
    t.f.stores.profiles.patchSettings(t.f.ids.profile, {
      concurrentTemplate: 'n'.repeat(WINDOWS_PROMPT_BUDGET + 1),
    });
    await expect(t.create(false)).rejects.toMatchObject({ code: 'prompt_too_long' });
    expect(t.launch).not.toHaveBeenCalled();
    const child = await t.create(true);
    expect(t.prompts).toEqual([undefined]);
    expect(t.f.service.get(child.id).id).toBe(child.id);
  });
});

describe('the same creation without the option', () => {
  it('sends the default note byte for byte and holds the control for that turn', async () => {
    const t = setup();
    const child = await t.create(false);
    expect(t.prompts).toEqual([DEFAULT_CONCURRENT_TEMPLATE]);
    expect(t.launch.mock.calls[0]![2]!.provider).toMatchObject({
      prompt: DEFAULT_CONCURRENT_TEMPLATE,
    });
    expect(t.readyAfterBind(0)).toBe(false);
    expect(t.historyPending(child.id)).toBe(false);
  });

  it('is what an interactive Claude child started by a peer gets (X40)', async () => {
    const t = setup({ id: 'claude-code' });
    const child = await t.peerStart();
    expect(t.f.service.get(child.chat_id).agent_type).toBe('claude-code');
    // The concurrency note, byte for byte, as its launch prompt.
    expect(t.prompts).toEqual([DEFAULT_CONCURRENT_TEMPLATE]);
    expect(t.launch.mock.calls[0]![2]!.provider).toMatchObject({
      prompt: DEFAULT_CONCURRENT_TEMPLATE,
    });
    expect(t.ownerOpts(0).prompt).toBe(DEFAULT_CONCURRENT_TEMPLATE);
    // So its control is built with `awaitingInitialTurn` true: not ready once bound.
    expect(t.readyAfterBind(0)).toBe(false);
  });

  it("sends the profile's own note byte for byte", async () => {
    const t = setup();
    const note = 'Two agents share this folder.\nAsk before you commit.';
    t.f.stores.profiles.patchSettings(t.f.ids.profile, { concurrentTemplate: note });
    await t.create(false);
    expect(t.prompts).toEqual([note]);
  });
});
