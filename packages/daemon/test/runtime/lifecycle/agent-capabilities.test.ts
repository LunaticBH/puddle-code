import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import {
  RUNTIME_PROTOCOL_VERSION,
  runtimeAgentCapabilities,
  runtimeAgentCapabilitiesSchema,
  runtimeReleaseCapabilities,
} from '@puddle/shared';
import { defaultAdapters } from '../../../src/agents/defaults.js';
import {
  selectedReleaseAccountEnv,
  selectedReleaseFreshRefs,
  selectedReleaseLaunchOptions,
  selectedReleaseListsProvider,
} from '../../../src/runtime/lifecycle/agent-capabilities.js';
import { ownRuntimeAgentCapabilities } from '../../../src/runtime/lifecycle/own-agent-capabilities.js';
import { runtimeRelease } from '../../helpers/runtime-release.js';

/**
 * Model and effort (chat mode C28) are stored only when the selected runtime
 * release declares `launchOptions: 1` in its own passive metadata file. An older
 * release lacks the file, and its owner would drop the fields without an error.
 */
const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

const protocol = `${RUNTIME_PROTOCOL_VERSION.major}.${RUNTIME_PROTOCOL_VERSION.minor}`;
function installed(write?: (release: string) => void) {
  const home = mkdtempSync(join(tmpdir(), 'puddle-agent-capabilities-'));
  homes.push(home);
  const release = runtimeRelease(home, '1.2.3', protocol);
  write?.(release.release);
  release.select();
  return home;
}
const file = (release: string, value: unknown) =>
  writeFileSync(
    join(release, 'RUNTIME_AGENT_CAPABILITIES.json'),
    typeof value === 'string' ? value : JSON.stringify(value),
  );

it('reads launchOptions from the selected release', () => {
  const home = installed((release) => file(release, runtimeAgentCapabilities('1.2.3')));
  expect(selectedReleaseLaunchOptions(home, 'claude-code')).toBe(true);
});

it('refuses an older release without the file, or with the huddle file only', () => {
  expect(selectedReleaseLaunchOptions(installed(), 'claude-code')).toBe(false);
  expect(
    selectedReleaseLaunchOptions(
      installed((release) =>
        writeFileSync(
          join(release, 'RUNTIME_CAPABILITIES.json'),
          JSON.stringify(runtimeReleaseCapabilities('1.2.3')),
        ),
      ),
      'claude-code',
    ),
  ).toBe(false);
});

it('fails closed on metadata that does not match or cannot be read', () => {
  const current = runtimeAgentCapabilities('1.2.3');
  for (const value of [
    runtimeAgentCapabilities('9.9.9'),
    { ...current, protocol: { major: current.protocol.major, minor: current.protocol.minor + 1 } },
    { ...current, launchOptions: 2 },
    { ...current, format: 2 },
    '{"format":1',
    'x'.repeat(64 * 1024),
  ])
    expect(
      selectedReleaseLaunchOptions(
        installed((release) => file(release, value)),
        'claude-code',
      ),
      JSON.stringify(value).slice(0, 40),
    ).toBe(false);
});

it('fails closed without a selected release', () => {
  const home = mkdtempSync(join(tmpdir(), 'puddle-agent-capabilities-none-'));
  homes.push(home);
  expect(selectedReleaseLaunchOptions(home, 'claude-code')).toBe(false);
});

it('keeps later fields readable by this daemon', () => {
  const later = { ...runtimeAgentCapabilities('1.2.3'), somethingLater: 1 };
  expect(runtimeAgentCapabilitiesSchema.safeParse(later).success).toBe(true);
  expect(
    selectedReleaseLaunchOptions(
      installed((release) => file(release, later)),
      'claude-code',
    ),
  ).toBe(true);
});

// K22: a placement whose chat cannot resume starts a new conversation with a
// new id, which only an owner that launches with `initial_ref` can do.
it('reads freshRefs from the selected release, and refuses one without it', () => {
  const current = runtimeAgentCapabilities('1.2.3');
  expect(current.freshRefs).toBe(1);
  expect(selectedReleaseFreshRefs(installed((release) => file(release, current)))).toBe(true);
  const { freshRefs: _omitted, ...older } = current;
  expect(selectedReleaseFreshRefs(installed((release) => file(release, older)))).toBe(false);
  expect(
    selectedReleaseLaunchOptions(
      installed((release) => file(release, older)),
      'claude-code',
    ),
  ).toBe(true);
  expect(selectedReleaseFreshRefs(installed())).toBe(false);
  expect(
    selectedReleaseFreshRefs(installed((release) => file(release, { ...current, freshRefs: 2 }))),
  ).toBe(false);
});

// K22 review: the owner sets a Gemini account's own environment (its key file
// store, and inherited keys taken out). An older owner would launch Gemini with
// the keychain entry every account shares and any key the daemon inherited.
it('reads accountEnv from the selected release, and refuses one without it', () => {
  const current = runtimeAgentCapabilities('1.2.3');
  expect(current.accountEnv).toBe(1);
  expect(selectedReleaseAccountEnv(installed((release) => file(release, current)))).toBe(true);
  const { accountEnv: _omitted, ...older } = current;
  expect(selectedReleaseAccountEnv(installed((release) => file(release, older)))).toBe(false);
  expect(selectedReleaseFreshRefs(installed((release) => file(release, older)))).toBe(true);
  expect(selectedReleaseAccountEnv(installed())).toBe(false);
  expect(
    selectedReleaseAccountEnv(installed((release) => file(release, { ...current, accountEnv: 2 }))),
  ).toBe(false);
});

// K23: an agent added after releases began listing their providers can run only
// on a release that names it. An older owner has no such adapter, and would fail
// after the launch intent was written.
it('reads the providers the selected release lists, and refuses one it does not name', () => {
  const current = runtimeAgentCapabilities('1.2.3', ['claude-code', 'antigravity']);
  expect(current.providers).toEqual(['claude-code', 'antigravity']);
  const home = installed((release) => file(release, current));
  expect(selectedReleaseListsProvider(home, 'antigravity')).toBe(true);
  expect(selectedReleaseListsProvider(home, 'other')).toBe(false);
  // A release from before K23 lists nothing, and keeps its other capabilities.
  const older = runtimeAgentCapabilities('1.2.3');
  expect(older).not.toHaveProperty('providers');
  const before = installed((release) => file(release, older));
  expect(selectedReleaseListsProvider(before, 'antigravity')).toBe(false);
  expect(selectedReleaseAccountEnv(before)).toBe(true);
  expect(selectedReleaseListsProvider(installed(), 'antigravity')).toBe(false);
  for (const providers of [[1], [''], 'antigravity', Array.from({ length: 65 }, (_, i) => `p${i}`)])
    expect(
      selectedReleaseListsProvider(
        installed((release) => file(release, { ...current, providers })),
        'antigravity',
      ),
      JSON.stringify(providers).slice(0, 40),
    ).toBe(false);
});

it('lists every adapter this build registers in its own release file', () => {
  const own = ownRuntimeAgentCapabilities('1.2.3');
  expect(own.providers).toEqual(defaultAdapters.map((adapter) => adapter.id));
  expect(runtimeAgentCapabilitiesSchema.parse(own)).toEqual(own);
});
