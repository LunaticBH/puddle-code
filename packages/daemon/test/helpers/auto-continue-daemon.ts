import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect } from 'vitest';
import { resolvePaths } from '../../src/paths.js';
import { readRuntimeJson, runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import { waitFor } from './daemon-fixtures.js';
import { assertFakeExecutable, writeFakeExecutable } from './fake-executable.js';
import { windowsDaemonPath, type MigrationDaemon } from './runtime-migration-daemon.js';

/**
 * The fake `claude` and the helpers the auto-continue daemon tests share
 * (`test/sessions/migration/auto-continue-owner.test.ts` and
 * `auto-continue-restart.test.ts`). Login and usage come from the fake, on a
 * PATH with no real Claude binary, and the test home's config names the
 * fake's folder as the only agent-search folder.
 */

const SYSTEM_PATH = ['/usr/bin', '/bin', '/usr/sbin', '/sbin'];
/** Folders in the default `agentPath`, checked as well in case the config is ignored. */
const DEFAULT_AGENT_FOLDERS = ['/usr/local/bin', '/opt/homebrew/bin'];
const WINDOWS = process.platform === 'win32';

/**
 * Windows cannot start the shell script below, so there the fake is Node
 * behind a `claude.cmd` (`writeFakeExecutable`): an npm shim, which the
 * daemon and the owner unwrap into `node`, or a plain batch file, which runs
 * through cmd.exe as a hand-written wrapper does. It answers `auth` and `-p`
 * as the shell script does. Started by the owner as the agent itself (the
 * continue adapter starts the fake on Windows), it records its exact
 * arguments in `claude-launches.jsonl` and waits, ending with its console or
 * after two minutes.
 */
const WINDOWS_FAKE = `import { appendFileSync, existsSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
const home = dirname(dirname(fileURLToPath(import.meta.url)));
const args = process.argv.slice(2);
if (args[0] === 'auth' || args[0] === '-p') {
  const account = basename(process.env.CLAUDE_CONFIG_DIR ?? '');
  appendFileSync(join(home, 'claude-paths.log'), (process.env.PATH ?? '') + '\\n');
  appendFileSync(join(home, 'claude-calls.log'), account + ' ' + args.join(' ') + '\\n');
  if (args[0] === 'auth') process.stdout.write('{"loggedIn": true, "authMethod": "claude.ai"}\\n');
  else if (account === 'target')
    process.stdout.write('Current session: 20% used · resets 6pm\\nCurrent week (all models): 35% used · resets Dec 9\\n');
  else process.stdout.write('Current session: 100% used · resets 6pm\\n');
} else {
  appendFileSync(join(home, 'claude-launches.jsonl'), JSON.stringify({ args }) + '\\n');
  // A target that cannot start (signed out, a dialog it leaves): it ends at once.
  if (existsSync(join(process.env.MIGRATION_ACCOUNT ?? '', 'exit-at-once'))) process.exit(3);
  const leave = () => process.exit(0);
  setTimeout(leave, 120_000);
  process.stdin.on('end', leave);
  process.stdin.on('error', leave);
  process.stdin.resume();
}
`;

/** Writes the fake `claude` and returns the daemon's PATH with it first. */
export function fakeClaude(home: string, form: 'npm' | 'batch' = 'npm'): string {
  if (!WINDOWS)
    for (const directory of [...SYSTEM_PATH, ...DEFAULT_AGENT_FOLDERS])
      expect(existsSync(join(directory, 'claude')), `${directory}/claude must not exist`).toBe(
        false,
      );
  const bin = join(home, 'bin');
  mkdirSync(bin, { mode: 0o700 });
  // Without this the daemon would search the default agent folders before `bin`.
  const configFile = resolvePaths(home).configFile;
  const config = existsSync(configFile)
    ? (JSON.parse(readFileSync(configFile, 'utf8')) as Record<string, unknown>)
    : {};
  writeFileSync(configFile, JSON.stringify({ ...config, agentPath: bin }, null, 2) + '\n');
  if (WINDOWS) {
    writeFakeExecutable(bin, 'claude', WINDOWS_FAKE, { form });
    const path = windowsDaemonPath(bin);
    assertFakeExecutable('claude', path, bin);
    return path;
  }
  const log = join(home, 'claude-calls.log');
  writeFileSync(
    join(bin, 'claude'),
    [
      '#!/bin/sh',
      `printf '%s\\n' "$PATH" >> '${join(home, 'claude-paths.log')}'`,
      `printf '%s %s\\n' "\${CLAUDE_CONFIG_DIR##*/}" "$*" >> '${log}'`,
      'case "$1" in',
      '  auth) echo \'{"loggedIn": true, "authMethod": "claude.ai"}\' ;;',
      '  -p) case "${CLAUDE_CONFIG_DIR##*/}" in',
      "      target) echo 'Current session: 20% used · resets 6pm'",
      "        echo 'Current week (all models): 35% used · resets Dec 9' ;;",
      "      *) echo 'Current session: 100% used · resets 6pm' ;;",
      '    esac ;;',
      '  *) exit 2 ;;',
      'esac',
      '',
    ].join('\n'),
    { mode: 0o700 },
  );
  return [bin, ...SYSTEM_PATH].join(':');
}

/**
 * After start-up: the daemon kept the fake's folder as its only agent-search
 * folder, so the first `claude` on its PATH is the fake, and every call the
 * fake saw ran with exactly that PATH.
 */
export function expectFakeClaudeFirst(home: string): void {
  const bin = join(home, 'bin');
  const config = JSON.parse(readFileSync(resolvePaths(home).configFile, 'utf8')) as {
    agentPath: string;
  };
  expect(config.agentPath).toBe(bin);
  if (WINDOWS) {
    // Every probe found the fake first on the PATH it ran with.
    const paths = join(home, 'claude-paths.log');
    const seen = existsSync(paths) ? readFileSync(paths, 'utf8').trim().split('\n') : [];
    for (const path of seen) {
      expect(path.split(';')[0]?.toLowerCase()).toBe(bin.toLowerCase());
      assertFakeExecutable('claude', path, bin);
    }
    return;
  }
  const searched = [...config.agentPath.split(':'), bin, ...SYSTEM_PATH];
  expect(searched.find((directory) => existsSync(join(directory, 'claude')))).toBe(bin);
  const paths = join(home, 'claude-paths.log');
  const seen = existsSync(paths) ? readFileSync(paths, 'utf8').trim().split('\n') : [];
  for (const path of seen) expect(path).toBe([bin, ...SYSTEM_PATH].join(':'));
}

export const calls = (home: string) => {
  const file = join(home, 'claude-calls.log');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
};

/**
 * A turn that fails at the usage limit. `StopFailure` gives `error:
 * "rate_limit"` for a usage limit and the hook forwards `error_details ||
 * error` (claude-code/control.ts).
 */
export async function failTurnAtLimit(h: MigrationDaemon) {
  await nativeTurn(h, { event: 'turn_failed', error: 'rate_limit' });
}

/** Posts one native turn to the source owner, as Claude's turn hook does, ended by `end`. */
export async function nativeTurn(
  { f, source, session }: MigrationDaemon,
  end: Record<string, unknown>,
) {
  const hook = readRuntimeJson(join(source.config_dir, `${session.id}.signals.json`)) as {
    url: string;
    nonce: string;
  };
  const send = async (body: Record<string, unknown>) => {
    const response = await fetch(hook.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ nonce: hook.nonce, agent_session_ref: session.id, ...body }),
      signal: AbortSignal.timeout(5000),
    });
    await response.arrayBuffer();
    expect(response.status).toBe(204);
  };
  const turn = randomUUID();
  await send({ turn_id: turn, event: 'turn_start', prompt_hash: 'b'.repeat(64) });
  await waitFor(() => f.sessions.get(session.id).status === 'running', 10_000);
  await send({ turn_id: turn, ...end });
}

export const attempts = (h: MigrationDaemon) =>
  h.f.db
    .prepare('SELECT outcome, target_account_id FROM auto_continue_attempts WHERE session_id = ?')
    .all(h.session.id) as Array<{ outcome: string; target_account_id: number | null }>;

/** The arguments each launch of the fake as the agent received (Windows only). */
export const launches = (home: string): string[][] => {
  const file = join(home, 'claude-launches.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => (JSON.parse(line) as { args: string[] }).args);
};

/** The continue message a failed switch kept for the next Resume, read from the shared database. */
export const kept = ({ f, session }: MigrationDaemon) =>
  (
    f.db.prepare('SELECT continue_pending FROM sessions WHERE id = ?').get(session.id) as {
      continue_pending: string | null;
    }
  ).continue_pending;

/** The `provider` of the launch record of the session's current owner. */
export const ownerLaunch = ({ f, session }: MigrationDaemon) =>
  (
    readRuntimeJson(
      join(runtimeDirectory(f.home, f.runtimes.ownerOf(session.id)!.runtime_id), 'launch.json'),
    ) as { provider: Record<string, unknown> }
  ).provider;
