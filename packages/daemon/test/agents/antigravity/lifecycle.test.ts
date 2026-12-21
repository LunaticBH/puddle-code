import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeLaunch } from '@puddle/shared';
import { pathListDelimiter, system32Path } from '@puddle/shared/node/platform';
import { ANTIGRAVITY_SIGNAL_SOURCE } from '../../../src/agents/antigravity/hooks.js';
import { antigravity } from '../../../src/agents/antigravity/index.js';
import { PEER_HELPER_ASSET, PEER_HELPER_SHA256 } from '../../../src/peers/helper/assets.js';
import { RuntimeAgent } from '../../../src/runtime/execution/agent.js';
import { runtimeDirectory } from '../../../src/runtime/ownership/storage.js';
import { playFakeAgy, writeFakeAgy, type FakeAgyRun } from '../../helpers/agents/fake-agy.js';

/**
 * K24, end to end with a fake `agy` that runs the commands Puddle installed in
 * the account's hooks.json, with payloads shaped as in the bundled 1.5.30
 * hooks.md, and the runtime that owns the agent receiving what they send:
 * `SessionStart` binds the exact conversation (and a later one rebinds),
 * `PreInvocation` means working and `Stop` waiting for input. A subagent's
 * events move nothing. A failing handler, an unreachable Puddle or a missing
 * pinned helper never stops the agent. No real agy runs.
 */
const windows = process.platform === 'win32';
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  vi.unstubAllEnvs();
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

/** A conversation id as Antigravity mints them (a UUID). */
const conversation = () => randomUUID();

async function owner(version = '1.5.30', options: { resumeRef?: string } = {}) {
  const home = mkdtempSync(join(tmpdir(), 'puddle-agy-runtime-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const bin = join(home, 'bin');
  const config = join(home, 'account');
  const workspace = join(home, 'work');
  for (const dir of [bin, config, workspace]) mkdirSync(dir, { mode: 0o700 });
  writeFakeAgy(bin, version);
  const launchPath = [
    bin,
    dirname(process.execPath),
    ...(windows ? [dirname(system32Path('cmd.exe'))] : ['/usr/bin', '/bin']),
  ].join(pathListDelimiter());
  antigravity.prepareConfigDir!(config);
  vi.stubEnv('PATH', windows ? dirname(system32Path('cmd.exe')) : '/usr/bin:/bin');
  const launch: RuntimeLaunch = {
    format: 1,
    identity: {
      runtime_id: randomUUID(),
      incarnation: randomUUID(),
      launch_id: randomUUID(),
      profile_id: '1111111111',
      project_id: '2222222222',
      session_id: randomUUID(),
      canonical_worktree_path: workspace,
    },
    secret: 'a'.repeat(64),
    main: { file: 'agy', args: [], cwd: workspace, env: { PATH: launchPath }, cols: 80, rows: 24 },
    provider: {
      id: 'antigravity',
      config_dir: config,
      mode: 'interactive',
      skip_permissions: false,
      ...(options.resumeRef === undefined ? {} : { resume_ref: options.resumeRef }),
    },
  };
  const directory = runtimeDirectory(home, launch.identity.runtime_id);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const lifecycle = vi.fn();
  const collision = vi.fn();
  const agent = new RuntimeAgent(home, launch, antigravity, {
    writeInput() {},
    lifecycle,
    state() {},
    collision,
  });
  cleanups.push(() => agent.close());
  const command = await agent.prepare();
  // The variables Windows needs to start Node and open a socket at all.
  const env: Record<string, string> = { ...command.env };
  if (windows)
    for (const name of ['SystemRoot', 'windir', 'PATHEXT', 'ComSpec', 'TEMP', 'TMP']) {
      const value = process.env[name];
      if (value !== undefined) env[name] = value;
    }
  const play = (steps: Parameters<typeof playFakeAgy>[3], overrides: Record<string, string> = {}) =>
    playFakeAgy(bin, { ...env, ...overrides }, workspace, steps);
  return { agent, command, config, directory, lifecycle, collision, play, workspace };
}

const refs = (lifecycle: ReturnType<typeof vi.fn>) =>
  lifecycle.mock.calls.map(
    ([event]) => (event as { agent_session_ref?: string }).agent_session_ref,
  );

function puddleRuns(runs: FakeAgyRun[]): FakeAgyRun[] {
  return runs.filter((run) => run.hook === 'puddle-lifecycle');
}

describe('Antigravity lifecycle hooks in a runtime (K24)', () => {
  it('runs a pinned helper copy, never the account one', async () => {
    const o = await owner();
    expect(o.agent.state().native_sync).toBe('full');
    const record = JSON.parse(readFileSync(join(o.directory, 'assets.json'), 'utf8')) as {
      node_path: string;
      files: Record<string, string>;
    };
    // The core peer helper is pinned beside the adapter's own (peer agents X9).
    expect(record.files).toEqual({
      'puddle-signal.mjs': createHash('sha256').update(ANTIGRAVITY_SIGNAL_SOURCE).digest('hex'),
      [PEER_HELPER_ASSET]: PEER_HELPER_SHA256,
    });
    expect(record.node_path).toBe(realpathSync(process.execPath));
    expect(o.command.env['PUDDLE_AGENT_HELPER_DIR']).toBe(join(o.directory, 'helpers'));
    expect(readFileSync(join(o.directory, 'helpers', 'puddle-signal.mjs'), 'utf8')).toBe(
      ANTIGRAVITY_SIGNAL_SOURCE,
    );
    // An account helper changed after the launch would leave a mark if it ran
    // (an ES module, as the helper is, so the mark is made if it ever runs).
    const marker = join(o.config, 'account-helper-ran');
    writeFileSync(
      join(o.config, 'puddle-signal.mjs'),
      `import { writeFileSync } from 'node:fs';\nwriteFileSync(${JSON.stringify(marker)}, '');\nprocess.stdout.write('{}\\n');\n`,
    );
    const id = conversation();
    const runs = await o.play([{ event: 'SessionStart', conversationId: id }]);
    expect(puddleRuns(runs)).toMatchObject([{ code: 0, timedOut: false }]);
    expect(JSON.parse(puddleRuns(runs)[0]!.stdout)).toEqual({});
    expect(existsSync(marker)).toBe(false);
    expect(refs(o.lifecycle)).toEqual([id]);
  });

  it('binds the conversation SessionStart names, then follows busy and idle', async () => {
    const o = await owner();
    const first = conversation();
    await o.play([{ event: 'SessionStart', conversationId: first }]);
    expect(o.lifecycle).toHaveBeenCalledWith(
      expect.objectContaining({
        event: 'session_start',
        agent_session_ref: first,
        cwd: o.workspace,
        source: 'startup',
      }),
    );
    await o.play([
      { event: 'PreInvocation', conversationId: first, invocationNum: 0 },
      { event: 'PreInvocation', conversationId: first, invocationNum: 1 },
    ]);
    expect(o.agent.state().status).toBe('running');
    const runs = await o.play([{ event: 'Stop', conversationId: first }]);
    expect(o.agent.state().status).toBe('waiting_input');
    const times = puddleRuns(runs).map((run) => run.ms);
    console.log(`Antigravity Stop hook: ${times.join(', ')} ms (${process.platform})`);
    // The payloads named the workspace as the agent's folder: nothing, its
    // `.agents/` least of all, was written there.
    expect(readdirSync(o.workspace)).toEqual([]);
  });

  it('rebinds to the new conversation a native clear or resume starts, and only then', async () => {
    const o = await owner();
    const first = conversation();
    const second = conversation();
    await o.play([{ event: 'SessionStart', conversationId: first }]);
    // Busy and idle never name a conversation for Puddle.
    await o.play([
      { event: 'PreInvocation', conversationId: second },
      { event: 'Stop', conversationId: second },
    ]);
    expect(refs(o.lifecycle)).toEqual([first]);
    await o.play([{ event: 'SessionStart', conversationId: second }]);
    expect(refs(o.lifecycle)).toEqual([first, second]);
    expect(o.collision).not.toHaveBeenCalled();
    // The same conversation starting again changes nothing.
    await o.play([{ event: 'SessionStart', conversationId: second }]);
    expect(refs(o.lifecycle).filter((ref) => ref !== second)).toEqual([first]);
  });

  it("never moves the session for a subagent's events", async () => {
    const o = await owner();
    const parent = conversation();
    const child = conversation();
    await o.play([
      { event: 'SessionStart', conversationId: parent },
      { event: 'PreInvocation', conversationId: parent },
      { event: 'SessionStart', conversationId: child, rootConversationId: parent },
      { event: 'PreInvocation', conversationId: child, rootConversationId: parent },
      { event: 'Stop', conversationId: child, rootConversationId: parent },
    ]);
    expect(refs(o.lifecycle)).toEqual([parent]);
    // The parent is still at work while its subagent stopped.
    expect(o.agent.state().status).toBe('running');
    await o.play([{ event: 'Stop', conversationId: parent, rootConversationId: parent }]);
    expect(o.agent.state().status).toBe('waiting_input');
  });

  // K24 review, finding 1: agy's language server can run more than one
  // top-level conversation (its conversations skill starts one over
  // ANTIGRAVITY_LS_ADDRESS), and its hooks carry this launch's signal address.
  it('never lets another top-level conversation take the session over or drive its status', async () => {
    const o = await owner();
    const main = conversation();
    const other = conversation();
    await o.play([
      { event: 'SessionStart', conversationId: main },
      { event: 'PreInvocation', conversationId: main },
      // Started by a tool call while the turn runs: no rootConversationId, as
      // a conversation of its own (or a subagent whose events leave it out).
      { event: 'SessionStart', conversationId: other },
      { event: 'PreInvocation', conversationId: other },
      { event: 'Stop', conversationId: other },
    ]);
    expect(refs(o.lifecycle)).toEqual([main]);
    expect(o.agent.state().status).toBe('running');
    await o.play([{ event: 'Stop', conversationId: main }]);
    expect(o.agent.state().status).toBe('waiting_input');
    // It goes on after the turn ended: its model calls change nothing.
    await o.play([{ event: 'PreInvocation', conversationId: other }]);
    expect(o.agent.state().status).toBe('waiting_input');
    await o.play([{ event: 'Stop', conversationId: other }]);
    expect(refs(o.lifecycle)).toEqual([main]);
    // At the prompt a clear or an in-agent resume starts a new conversation,
    // and that one rebinds.
    const cleared = conversation();
    await o.play([
      { event: 'SessionStart', conversationId: cleared },
      { event: 'PreInvocation', conversationId: cleared },
    ]);
    expect(refs(o.lifecycle)).toEqual([main, cleared]);
    expect(o.agent.state().status).toBe('running');
    expect(o.collision).not.toHaveBeenCalled();
  });

  it('keeps a resumed session on its own conversation before any hook named it', async () => {
    const resumed = conversation();
    const o = await owner('1.5.30', { resumeRef: resumed });
    const other = conversation();
    // Another conversation's model call reports nothing.
    await o.play([{ event: 'PreInvocation', conversationId: other }]);
    expect(o.agent.state().status).toBe('starting');
    await o.play([
      { event: 'PreInvocation', conversationId: resumed },
      { event: 'SessionStart', conversationId: other },
    ]);
    expect(o.agent.state().status).toBe('running');
    expect(o.agent.state().agent_session_ref).toBe(resumed);
    expect(o.lifecycle).not.toHaveBeenCalled();
    await o.play([{ event: 'Stop', conversationId: resumed }]);
    expect(o.agent.state().status).toBe('waiting_input');
  });

  it('ignores payloads it cannot trust: malformed, oversized, mislabelled or without a usable id', async () => {
    const o = await owner();
    const runs = await o.play([
      { event: 'SessionStart', conversationId: conversation(), raw: '{"conversationId": ' },
      {
        event: 'SessionStart',
        conversationId: conversation(),
        raw: JSON.stringify({
          conversationId: randomUUID(),
          cwd: o.workspace,
          pad: 'x'.repeat(1024 * 1024),
        }),
      },
      {
        event: 'SessionStart',
        conversationId: conversation(),
        raw: JSON.stringify({
          conversationId: randomUUID(),
          cwd: o.workspace,
          hookEventName: 'Stop',
        }),
      },
      { event: 'SessionStart', conversationId: '../escape' },
      { event: 'SessionStart', conversationId: 'x'.repeat(129) },
    ]);
    expect(o.lifecycle).not.toHaveBeenCalled();
    // Every one still answered at once with a valid empty output.
    expect(puddleRuns(runs)).toHaveLength(5);
    for (const run of puddleRuns(runs)) {
      expect(run).toMatchObject({ code: 0, timedOut: false });
      expect(JSON.parse(run.stdout)).toEqual({});
    }
  });

  it('never holds the agent up: a failing hook, an unreachable Puddle and a missing helper copy', async () => {
    const o = await owner();
    // The owner's own handler in the same file fails before Puddle's runs
    // (`exit 7` means the same to sh and to cmd).
    const file = join(o.config, 'home', '.gemini', 'config', 'hooks.json');
    const hooks = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
    writeFileSync(file, JSON.stringify({ broken: { Stop: [{ command: 'exit 7' }] }, ...hooks }));
    const id = conversation();
    let runs = await o.play([{ event: 'Stop', conversationId: id }]);
    expect(runs.map((run) => [run.hook, run.code])).toEqual([
      ['broken', 7],
      ['puddle-lifecycle', 0],
    ]);
    expect(o.agent.state().status).toBe('waiting_input');
    // Nothing listens on the signal address: the hook still answers within its bound.
    runs = await o.play([{ event: 'Stop', conversationId: id }], {
      PUDDLE_AGENT_SIGNAL_URL: 'http://127.0.0.1:9/agent-signal',
    });
    expect(puddleRuns(runs)).toMatchObject([{ code: 0, timedOut: false }]);
    expect(puddleRuns(runs)[0]!.ms).toBeLessThan(5000);
    // A helper copy that has gone: the dispatcher fails at once, never runs the account helper.
    runs = await o.play([{ event: 'Stop', conversationId: id }], {
      PUDDLE_AGENT_HELPER_DIR: join(o.directory, 'missing'),
    });
    expect(puddleRuns(runs)).toHaveLength(1);
    expect(puddleRuns(runs)[0]!.code).not.toBe(0);
    expect(puddleRuns(runs)[0]!.timedOut).toBe(false);
  });

  it('claims no native synchronisation for an agy older than 1.5.30, and its hooks report nothing', async () => {
    const o = await owner('1.5.29');
    expect(o.agent.state().native_sync).toBe('fallback');
    // K24 review: the account's file still holds Puddle's hook, and an older
    // agy may run it, but only a launch that verified the hooks lets them
    // report. Otherwise the daemon's snapshot capture and the hook would both
    // name the conversation.
    const id = conversation();
    const runs = await o.play([
      { event: 'SessionStart', conversationId: id },
      { event: 'PreInvocation', conversationId: id },
      { event: 'Stop', conversationId: id },
    ]);
    expect(puddleRuns(runs)).toHaveLength(3);
    for (const run of puddleRuns(runs)) {
      expect(run).toMatchObject({ code: 0, timedOut: false });
      expect(JSON.parse(run.stdout)).toEqual({});
    }
    expect(o.lifecycle).not.toHaveBeenCalled();
    expect(o.agent.state().status).toBe('starting');
  });

  it("reports nothing from a hook whose launch switch is not this launch's", async () => {
    const o = await owner();
    expect(o.command.env['PUDDLE_ANTIGRAVITY_HOOKS']).toBe(
      o.command.env['PUDDLE_AGENT_SIGNAL_NONCE'],
    );
    const id = conversation();
    for (const value of ['1', 'another launch']) {
      await o.play(
        [
          { event: 'SessionStart', conversationId: id },
          { event: 'Stop', conversationId: id },
        ],
        { PUDDLE_ANTIGRAVITY_HOOKS: value },
      );
    }
    expect(o.lifecycle).not.toHaveBeenCalled();
    expect(o.agent.state().status).toBe('starting');
  });
});
