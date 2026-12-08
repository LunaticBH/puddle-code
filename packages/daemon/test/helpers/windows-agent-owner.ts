import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { RuntimeLaunch, RuntimeState } from '@puddle/shared';
import { atomicPrivateJson } from '@puddle/shared/node';
import { getEnv, system32Path } from '@puddle/shared/node/platform';
import { RuntimeClient } from '../../src/runtime/transport/client.js';
import { runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import { clients, launchOwner, waitForOwner } from './runtime-fixture.js';

/**
 * Shared pieces of the Windows agent-in-owner tests (stage 3: Claude Code in
 * S3-4, Gemini CLI and OpenCode in S3-7). A real owner, the runtime fixture's
 * bundled puddler with the real adapters, runs a fake agent CLI written by
 * `writeFakeExecutable` that logs what it does as JSON lines.
 */

export interface FakeRecord {
  kind: string;
  [key: string]: unknown;
}

/** The test bin, Node's directory and System32: no installed agent CLI can be reached. */
export function fakeAgentPath(bin: string): string {
  return [bin, dirname(process.execPath), dirname(system32Path('cmd.exe'))].join(';');
}

/** The Windows variables a console programme, Node and the shells need, and nothing else. */
export function windowsAgentEnv(home: string, path: string): Record<string, string> {
  const env: Record<string, string> = { USERPROFILE: home, HOME: home, PATH: path };
  for (const name of ['SystemRoot', 'windir', 'PATHEXT', 'ComSpec', 'TEMP', 'TMP']) {
    const value = getEnv(process.env, name, 'win32');
    if (value !== undefined) env[name] = value;
  }
  return env;
}

export function fakeRecords(file: string): FakeRecord[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as FakeRecord);
}

export async function until<T>(
  check: () => T | undefined | false | Promise<T | undefined | false>,
  what: string,
  timeoutMs = 30_000,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value) return value;
    if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
}

export async function agentState(client: RuntimeClient): Promise<RuntimeState['agent']> {
  await client.request({ t: 'inspect' });
  return client.state?.agent ?? null;
}

/**
 * Writes `launch` as the runtime's intent, starts its owner and connects a
 * controller client. The fixture's `afterEach` stops the owner and closes the
 * client.
 */
export async function startAgentOwner(
  home: string,
  launch: RuntimeLaunch,
  controller: Parameters<typeof RuntimeClient.open>[2],
) {
  const directory = runtimeDirectory(home, launch.identity.runtime_id);
  atomicPrivateJson(join(directory, 'launch.json'), launch);
  const owner = launchOwner(home, launch.identity.runtime_id, 'puddler.mjs');
  await waitForOwner(owner, directory);
  const client = await RuntimeClient.open(home, launch, controller);
  clients.push(client);
  return { owner, client };
}
