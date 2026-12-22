import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  RUNTIME_PROTOCOL_VERSION,
  runtimeAgentCapabilities,
  runtimeAgentCapabilitiesSchema,
  type CreateSessionRequest,
} from '@puddle/shared';
import type { AgentAdapter } from '../../src/agents/adapter.js';
import { claudeCode } from '../../src/agents/claude-code/index.js';
import { defaultAdapters } from '../../src/agents/defaults.js';
import { selectedReleaseLaunchOptions } from '../../src/runtime/lifecycle/agent-capabilities.js';
import { RuntimeLauncher } from '../../src/runtime/lifecycle/launcher.js';
import { ownRuntimeAgentCapabilities } from '../../src/runtime/lifecycle/own-agent-capabilities.js';
import { fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';
import { runtimeRelease } from '../helpers/runtime-release.js';

/**
 * Per-agent launch option capability (peer agents X3). A model or effort is
 * stored only when the selected runtime release names the agent in
 * `launchOptionAgents`, so an older owner never drops a choice for an agent it
 * cannot pass one to. A release with only the release-wide `launchOptions: 1`
 * counts as Claude Code and Antigravity, the agents with a catalogue when that
 * flag shipped. Missing or unreadable metadata refuses every choice.
 */
const homes: string[] = [];
const fixtures: ReturnType<typeof fixture>[] = [];
afterEach(() => {
  for (const f of fixtures.splice(0)) {
    f.service.beginShutdown();
    f.onboarding.dispose();
  }
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const protocol = `${RUNTIME_PROTOCOL_VERSION.major}.${RUNTIME_PROTOCOL_VERSION.minor}`;

/** A selected runtime release whose agent metadata file holds `value` (none when undefined). */
function installed(value?: unknown): string {
  const home = mkdtempSync(join(tmpdir(), 'puddle-launch-option-agents-'));
  homes.push(home);
  const release = runtimeRelease(home, '1.2.3', protocol);
  if (value !== undefined)
    writeFileSync(
      join(release.release, 'RUNTIME_AGENT_CAPABILITIES.json'),
      typeof value === 'string' ? value : JSON.stringify(value),
    );
  release.select();
  return home;
}

/** Metadata from before X3: the release-wide flag and no per-agent list. */
function beforeX3(): Record<string, unknown> {
  const { launchOptionAgents: _omitted, ...older } = runtimeAgentCapabilities('1.2.3') as Record<
    string,
    unknown
  >;
  return older;
}

const claudeOnly = () => ({ ...beforeX3(), launchOptionAgents: ['claude-code'] });

/**
 * A session service whose launcher reads the selected release in `home`
 * through the real `RuntimeLauncher.launchOptionsSupported`. The launch
 * itself is recorded and never dispatched.
 */
function setup(home: string, id: string) {
  const adapter: AgentAdapter = { ...fakeAdapter({ id }), launchOptions: claudeCode.launchOptions };
  const real = new RuntimeLauncher({ home } as never, { installed: true });
  const launch = vi.fn<RuntimeLauncher['launch']>(async () => {});
  const asked: unknown[] = [];
  const launchOptionsSupported = (...args: unknown[]) => {
    asked.push(...args);
    return (real.launchOptionsSupported as (...a: unknown[]) => boolean)(...args);
  };
  const f = fixture({
    adapter,
    runtimeLauncher: { launch, launchOptionsSupported } as unknown as RuntimeLauncher,
  });
  fixtures.push(f);
  const create = (body: Partial<CreateSessionRequest> = {}) =>
    f.service.create({
      project_id: f.ids.project,
      account_id: f.ids.account,
      separate_branch: false,
      separate_worktree: false,
      ...body,
    });
  const settings = (sessionId: string, model: string | null, effort: string | null) => () =>
    f.service.updateAgentSettings(sessionId, { model, effort } as never);
  return { f, launch, create, settings, asked };
}

const refused = { status: 409, code: 'launch_options_unsupported' };

describe('a release that names only Claude Code', () => {
  it('refuses a Codex choice with 409 on create, and creates nothing', async () => {
    const { f, launch, create, asked } = setup(installed(claudeOnly()), 'codex');
    await expect(create({ model: 'gpt-6-astra', effort: 'high' })).rejects.toMatchObject(refused);
    await expect(create({ model: 'gpt-6-astra' })).rejects.toMatchObject(refused);
    expect(f.stores.sessions.list()).toHaveLength(0);
    expect(launch).not.toHaveBeenCalled();
    expect(asked).toContain('codex');
    // A choice-free Codex chat is unchanged.
    const session = await create();
    expect(session).not.toHaveProperty('agent_model');
  });

  it('refuses a Codex choice with 409 on agent-settings, stores nothing and lets it clear', async () => {
    const { f, create, settings } = setup(installed(claudeOnly()), 'codex');
    const session = await create();
    expect(f.service.agentSettings(session.id).choose).toBe('runtime_outdated');
    expect(settings(session.id, 'gpt-6-astra', 'high')).toThrow(
      expect.objectContaining(refused) as Error,
    );
    expect(settings(session.id, null, 'high')).toThrow(expect.objectContaining(refused) as Error);
    expect(f.service.get(session.id)).not.toHaveProperty('agent_model');
    expect(f.service.get(session.id)).not.toHaveProperty('agent_effort');
    expect(settings(session.id, null, null)()).toMatchObject({ model: null, effort: null });
  });

  it('accepts a Claude Code choice on create and on agent-settings', async () => {
    const { create, settings, asked, f } = setup(installed(claudeOnly()), 'claude-code');
    const session = await create({ model: 'opus', effort: 'high' });
    expect(session).toMatchObject({ agent_model: 'opus', agent_effort: 'high' });
    expect(f.service.agentSettings(session.id).choose).toBe('available');
    expect(settings(session.id, 'sonnet', 'low')()).toMatchObject({
      model: 'sonnet',
      effort: 'low',
    });
    expect(asked.every((agent) => agent === 'claude-code')).toBe(true);
  });

  it('refuses to resume a stored Codex choice once the release no longer names Codex', async () => {
    const home = installed({ ...beforeX3(), launchOptionAgents: ['claude-code', 'codex'] });
    const { f, launch, create } = setup(home, 'codex');
    const session = await create({ model: 'gpt-6-astra' });
    f.stores.sessions.setAgentSessionRef(session.id, 'exact-ref');
    writeFileSync(join(f.stores.accounts.get(f.ids.account).config_dir, 'conv-exact-ref'), '');
    f.stores.sessions.setStatus(session.id, 'exited');
    // The selector moves to a release whose owner passes no Codex choice.
    const older = runtimeRelease(home, '1.2.3', protocol);
    writeFileSync(
      join(older.release, 'RUNTIME_AGENT_CAPABILITIES.json'),
      JSON.stringify(claudeOnly()),
    );
    older.select();
    await expect(f.service.resume(session.id)).rejects.toMatchObject(refused);
    expect(launch).toHaveBeenCalledTimes(1);
    expect(f.service.get(session.id)).toMatchObject({
      status: 'exited',
      agent_model: 'gpt-6-astra',
    });
  });
});

describe('a release from before X3', () => {
  it('counts as Claude Code and Antigravity, and refuses Codex', async () => {
    const home = installed(beforeX3());
    expect(selectedReleaseLaunchOptions(home, 'claude-code')).toBe(true);
    expect(selectedReleaseLaunchOptions(home, 'antigravity')).toBe(true);
    expect(selectedReleaseLaunchOptions(home, 'codex')).toBe(false);
    expect(selectedReleaseLaunchOptions(home, 'opencode')).toBe(false);
    const codex = setup(home, 'codex');
    await expect(codex.create({ effort: 'high' })).rejects.toMatchObject(refused);
    const claude = setup(home, 'claude-code');
    expect(await claude.create({ effort: 'high' })).toMatchObject({ agent_effort: 'high' });
    const antigravity = setup(home, 'antigravity');
    expect(await antigravity.create({ model: 'opus' })).toMatchObject({ agent_model: 'opus' });
  });

  it('still refuses every agent without the release-wide flag', () => {
    const { launchOptions: _omitted, ...none } = beforeX3();
    const home = installed(none);
    for (const agent of ['claude-code', 'antigravity', 'codex'])
      expect(selectedReleaseLaunchOptions(home, agent)).toBe(false);
  });
});

describe('missing or unreadable metadata', () => {
  it('refuses every choice', async () => {
    const current = { ...beforeX3(), launchOptionAgents: ['claude-code', 'codex'] };
    for (const value of [
      undefined,
      '{"format":1',
      'x'.repeat(64 * 1024),
      { ...current, version: '9.9.9' },
      { ...current, launchOptionAgents: 'claude-code' },
      { ...current, launchOptionAgents: [''] },
      { ...current, launchOptionAgents: [1] },
      { ...current, launchOptionAgents: Array.from({ length: 65 }, (_, i) => `a${i}`) },
    ]) {
      const home = installed(value);
      for (const agent of ['claude-code', 'antigravity', 'codex'])
        expect(
          selectedReleaseLaunchOptions(home, agent),
          `${agent} ${JSON.stringify(value)?.slice(0, 40)}`,
        ).toBe(false);
    }
    const { f, create } = setup(installed(), 'claude-code');
    await expect(create({ model: 'opus' })).rejects.toMatchObject(refused);
    expect(f.stores.sessions.list()).toHaveLength(0);
  });

  it('refuses every choice without a selected release', () => {
    const home = mkdtempSync(join(tmpdir(), 'puddle-launch-option-agents-none-'));
    homes.push(home);
    expect(selectedReleaseLaunchOptions(home, 'claude-code')).toBe(false);
  });
});

describe('generated metadata', () => {
  it('lists exactly the adapters with a catalogue', () => {
    const own = ownRuntimeAgentCapabilities('1.2.3');
    const withCatalogue = defaultAdapters
      .filter((adapter) => adapter.launchOptions !== undefined)
      .map((adapter) => adapter.id);
    expect(own.launchOptionAgents).toEqual(withCatalogue);
    expect(own.launchOptionAgents).toEqual(expect.arrayContaining(['claude-code', 'antigravity']));
    for (const adapter of defaultAdapters.filter((a) => a.launchOptions === undefined))
      expect(own.launchOptionAgents).not.toContain(adapter.id);
    expect(own.launchOptions).toBe(1);
    expect(runtimeAgentCapabilitiesSchema.parse(own)).toEqual(own);
    // The release this build writes accepts each of them, and no other.
    const home = installed(own);
    for (const adapter of defaultAdapters)
      expect(selectedReleaseLaunchOptions(home, adapter.id), adapter.id).toBe(
        withCatalogue.includes(adapter.id),
      );
  });

  it('keeps the field off metadata written without a list', () => {
    expect(runtimeAgentCapabilities('1.2.3')).not.toHaveProperty('launchOptionAgents');
  });
});
