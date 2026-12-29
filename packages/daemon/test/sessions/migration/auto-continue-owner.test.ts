import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, lstatSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, it } from 'vitest';
import { DEFAULT_AUTO_CONTINUE_TEMPLATE } from '@puddle/shared';
import { resolvePaths } from '../../../src/paths.js';
import { readRuntimeJson, runtimeDirectory } from '../../../src/runtime/ownership/storage.js';
import { waitFor } from '../../helpers/daemon-fixtures.js';
import { assertFakeExecutable, writeFakeExecutable } from '../../helpers/fake-executable.js';
import { ClaudeTranscriptBuilder, textBlock } from '../../helpers/claude-transcript.js';
import {
  CONTINUE_STORE_KEY,
  EXIT_AT_ONCE,
  PROMPT_RECORDED,
  continueTranscript,
} from '../../helpers/runtime-continue-adapter.js';
import {
  liveMigration,
  windowsDaemonPath,
  type MigrationDaemon,
} from '../../helpers/runtime-migration-daemon.js';

/**
 * P14c: the whole auto-continue path through a real daemon process and real
 * independent runtime owners. Two accounts of one provider share a conversation
 * store. The agent reports a failed turn shaped like Claude's `StopFailure`
 * hook for a usage limit, and the daemon moves the session to the other account
 * by itself, resuming it there with the profile's continue message.
 *
 * Login and usage come from a fake `claude`. The daemon's PATH is the fake's
 * folder followed by the system folders, and none of those may hold another
 * `claude`. The daemon puts its configured agent-search folders ahead of its
 * PATH at start-up (`applyAgentPath`), and the default list names real system
 * folders such as `/usr/local/bin`. The test home's config therefore sets
 * `agentPath` to the fake's folder alone, so no real Claude binary or config
 * directory is ever used.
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
function fakeClaude(home: string, form: 'npm' | 'batch' = 'npm'): string {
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
function expectFakeClaudeFirst(home: string): void {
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

const calls = (home: string) => {
  const file = join(home, 'claude-calls.log');
  return existsSync(file) ? readFileSync(file, 'utf8').trim().split('\n') : [];
};

/**
 * A turn that fails at the usage limit. `StopFailure` gives `error:
 * "rate_limit"` for a usage limit and the hook forwards `error_details ||
 * error` (claude-code/control.ts).
 */
async function failTurnAtLimit(h: MigrationDaemon) {
  await nativeTurn(h, { event: 'turn_failed', error: 'rate_limit' });
}

/** Posts one native turn to the source owner, as Claude's turn hook does, ended by `end`. */
async function nativeTurn({ f, source, session }: MigrationDaemon, end: Record<string, unknown>) {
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

const attempts = (h: MigrationDaemon) =>
  h.f.db
    .prepare('SELECT outcome, target_account_id FROM auto_continue_attempts WHERE session_id = ?')
    .all(h.session.id) as Array<{ outcome: string; target_account_id: number | null }>;

/** The arguments each launch of the fake as the agent received (Windows only). */
const launches = (home: string): string[][] => {
  const file = join(home, 'claude-launches.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => (JSON.parse(line) as { args: string[] }).args);
};

/**
 * The whole automatic switch at a limit. `message` is the profile's continue
 * message, the default one when absent. `form` is the fake's launcher on
 * Windows (ignored elsewhere).
 */
async function switchesAtLimit(message?: string, form: 'npm' | 'batch' = 'npm') {
  const prompt = message ?? DEFAULT_AUTO_CONTINUE_TEMPLATE;
  await liveMigration(
    async (h) => {
      const { f, fetchJson, request, source, target, session } = h;
      expectFakeClaudeFirst(f.home);
      expect(session.agent_session_ref).toBe(session.id);
      const settings = await fetchJson(`/api/profiles/${f.profile.id}/settings`, 'PATCH', {
        autoContinue: true,
        ...(message === undefined ? {} : { autoContinueTemplate: message }),
      });
      expect(settings.ok, JSON.stringify(settings.value)).toBe(true);
      const original = f.runtimes.ownerOf(session.id)!;
      expect(original.account_id).toBe(source.id);

      await failTurnAtLimit(h);
      await waitFor(() => f.sessions.get(session.id).account_id === target.id, 30_000);

      // The limit came from the hook, and its decision was claimed once.
      const limits = f.db
        .prepare('SELECT source FROM runtime_limits WHERE runtime_id = ?')
        .all(original.runtime_id) as Array<{ source: string }>;
      expect(limits).toEqual([{ source: 'hook' }]);
      await waitFor(() => attempts(h)[0]?.outcome === 'switched', 10_000);
      expect(attempts(h)).toEqual([{ outcome: 'switched', target_account_id: target.id }]);
      expect(f.events.list(session.id).filter(({ type }) => type === 'migrated')).toHaveLength(1);

      // The replacement owner resumed the same conversation on the target
      // account with the profile's continue message as the prompt.
      await waitFor(() => f.runtimes.ownerOf(session.id)?.runtime_id !== original.runtime_id);
      const replacement = f.runtimes.ownerOf(session.id)!;
      expect(replacement.account_id).toBe(target.id);
      expect(f.runtimes.get(original.runtime_id)?.state).toBe('exited');
      expect(
        readRuntimeJson(join(runtimeDirectory(f.home, replacement.runtime_id), 'launch.json')),
      ).toMatchObject({
        provider: {
          config_dir: target.config_dir,
          resume_ref: session.id,
          prompt,
        },
      });
      await waitFor(() => existsSync(join(target.config_dir, `${session.id}.launch-args.json`)));
      expect(readRuntimeJson(join(target.config_dir, `${session.id}.launch-args.json`))).toEqual({
        args: ['--resume', session.id, prompt],
        resumed: true,
      });
      if (WINDOWS) {
        // The fake itself received the message exactly as typed, through the
        // real launch: first started on the source, then resumed on the target.
        await waitFor(() => launches(f.home).length === 2, 20_000);
        expect(launches(f.home)).toEqual([['-i'], ['--resume', session.id, prompt]]);
      }

      // Nothing copied the conversation: both accounts link the one store.
      const store = join(
        resolvePaths(f.home).profileSessionsDir(f.profile.id, 'runtime-continue-test'),
        CONTINUE_STORE_KEY,
      );
      expect(existsSync(join(store, `${session.id}.jsonl`))).toBe(true);
      for (const account of [source, target]) {
        expect(
          lstatSync(join(account.config_dir, 'projects', CONTINUE_STORE_KEY)).isSymbolicLink(),
        ).toBe(true);
        expect(existsSync(continueTranscript(account.config_dir, session.id))).toBe(true);
      }

      // Selection asked the fake `claude` about the other account only.
      const log = calls(f.home);
      expect(log).toContain('target auth status');
      expect(log).toContain('target -p /usage');
      expect(log.filter((line) => line.startsWith('source -p'))).toEqual([]);
      expect(readFileSync(join(f.home, 'claude-paths.log'), 'utf8')).not.toBe('');
      expectFakeClaudeFirst(f.home);
      await request(`/api/sessions/${session.id}/kill`);
    },
    { agentType: 'runtime-continue-test', path: (home) => fakeClaude(home, form) },
  );
}

it('moves a session whose turn failed at its usage limit to the other account with the continue message', async () => {
  await switchesAtLimit();
}, 90_000);

it('carries a continue message with spaces, quotes and accents exactly as typed', async () => {
  await switchesAtLimit(`Carry on with "the plan" and 'its notes', café déjà vu`);
}, 90_000);

// Windows only: a `claude` that is a plain batch file starts through cmd.exe,
// which cannot carry a double quote, `%` or `!` (the check before the stop
// refuses those), so this message has single quotes only. POSIX has no batch
// files, and the case above covers the same message path there.
it.runIf(WINDOWS)(
  'carries a continue message through a claude.cmd that runs through cmd.exe',
  async () => {
    await switchesAtLimit(`Carry on with 'the plan' (step 2) & its notes, café déjà vu`, 'batch');
  },
  90_000,
);

// Windows only: a folder that is a process's working directory cannot be
// removed there, which holds the target's store busy for every attempt. POSIX
// removes such a folder, and links never wait on a busy store.
it.runIf(WINDOWS)(
  'resumes on the source account when the target store stays busy through every attempt',
  async () => {
    const holders: Array<{ child: ChildProcess; stop: string }> = [];
    try {
      await liveMigration(
        async (h) => {
          const { f, fetchJson, source, target, session } = h;
          const original = f.runtimes.ownerOf(session.id)!;
          // A finished turn leaves the session idle, so a switch may stop it.
          await nativeTurn(h, { event: 'turn_complete' });
          await waitFor(() => f.sessions.get(session.id).status !== 'running', 10_000);
          const preflight = await fetchJson(`/api/sessions/${session.id}/migrate/preflight`);
          expect(preflight.ok, JSON.stringify(preflight.value)).toBe(true);
          const answer = await fetchJson(`/api/sessions/${session.id}/migrate`, 'POST', {
            account_id: target.id,
            expected_preflight: (preflight.value as { fingerprint: string }).fingerprint,
          });
          expect(answer.status, JSON.stringify(answer.value)).toBe(409);
          expect((answer.value as { error: { message: string } }).error.message).toMatch(
            /switch was not done and the session continues on the original account/,
          );

          // Nothing moved: the session stays on the source, and a new owner
          // resumed it there, finding the conversation in the shared store.
          expect(f.sessions.get(session.id).account_id).toBe(source.id);
          await waitFor(() => f.runtimes.ownerOf(session.id)?.runtime_id !== original.runtime_id);
          const resumed = f.runtimes.ownerOf(session.id)!;
          expect(resumed.account_id).toBe(source.id);
          expect(
            readRuntimeJson(join(runtimeDirectory(f.home, resumed.runtime_id), 'launch.json')),
          ).toMatchObject({ provider: { config_dir: source.config_dir, resume_ref: session.id } });
          await waitFor(() => launches(f.home).length === 2, 20_000);
          expect(launches(f.home)[1]?.slice(0, 2)).toEqual(['--resume', session.id]);
          expect(existsSync(continueTranscript(source.config_dir, session.id))).toBe(true);
          expect(existsSync(continueTranscript(target.config_dir, session.id))).toBe(false);
          expect(f.events.list(session.id).filter(({ type }) => type === 'migrated')).toEqual([]);
          // It was the held folder that refused the link.
          expect(h.daemon.errors()).toMatch(
            /conversation store \S+ is in use \((EBUSY|EPERM|EACCES)\); adoption will retry/,
          );
          await fetchJson(`/api/sessions/${session.id}/kill`, 'POST', {});
        },
        {
          agentType: 'runtime-continue-test',
          path: (home) => fakeClaude(home),
          beforeDaemon: ({ target }) => {
            // A real store folder on the target, the working directory of a
            // hidden Node process until its `stop` file exists.
            const store = join(target.config_dir, 'projects', CONTINUE_STORE_KEY);
            mkdirSync(store, { recursive: true, mode: 0o700 });
            const stop = join(dirname(target.config_dir), 'busy-holder-stop');
            const child = spawn(
              process.execPath,
              [
                '-e',
                'const fs=require("node:fs"),f=process.argv[1];setInterval(()=>{if(fs.existsSync(f))process.exit(0)},100);setTimeout(()=>process.exit(0),12e4)',
                stop,
              ],
              { cwd: store, stdio: 'ignore', windowsHide: true },
            );
            holders.push({ child, stop });
          },
        },
      );
    } finally {
      for (const { child, stop } of holders) {
        if (child.exitCode !== null || child.signalCode !== null) continue;
        const exit = once(child, 'exit');
        writeFileSync(stop, '');
        const timer = setTimeout(() => child.kill(), 10_000);
        try {
          await exit;
        } finally {
          clearTimeout(timer);
        }
      }
    }
  },
  90_000,
);

it('records the limit and leaves the session alone while auto-continue is off', async () => {
  await liveMigration(
    async (h) => {
      const { f, request, source, session } = h;
      expectFakeClaudeFirst(f.home);
      const original = f.runtimes.ownerOf(session.id)!;
      await failTurnAtLimit(h);
      await waitFor(() => attempts(h).length > 0, 30_000);
      expect(attempts(h)).toEqual([{ outcome: 'disabled', target_account_id: null }]);
      expect(f.sessions.get(session.id).account_id).toBe(source.id);
      expect(f.runtimes.ownerOf(session.id)?.runtime_id).toBe(original.runtime_id);
      expect(f.events.list(session.id).filter(({ type }) => type === 'migrated')).toEqual([]);
      expect(calls(f.home).filter((line) => line.includes('-p /usage'))).toEqual([]);
      expectFakeClaudeFirst(f.home);
      await request(`/api/sessions/${session.id}/kill`);
    },
    { agentType: 'runtime-continue-test', path: (home) => fakeClaude(home) },
  );
}, 90_000);

/**
 * K1: a switch by hand through the route, with auto-continue off. The daemon
 * reads the conversation's last turn from a synthetic transcript in Claude's
 * own format, through Claude's chat transcript hooks:
 *
 * - `limit`: the turn failed at the limit (hook) and the transcript holds
 *   nothing that says, so the limit decides and the message is sent.
 * - `unanswered`: no limit, and the transcript ends on an API error row after
 *   the owner's message, so the message is sent.
 * - `settled`: no limit, and the transcript ends on a reply, so nothing is sent.
 */
async function switchesByHand(kind: 'limit' | 'unanswered' | 'settled') {
  const sends = kind !== 'settled';
  await liveMigration(
    async (h) => {
      const { f, fetchJson, request, source, target, session } = h;
      expectFakeClaudeFirst(f.home);
      const original = f.runtimes.ownerOf(session.id)!;
      if (kind === 'limit') {
        await failTurnAtLimit(h);
        // Auto-continue is off: it records the limit as decided and does nothing.
        await waitFor(() => attempts(h).length > 0, 30_000);
        expect(attempts(h)).toEqual([{ outcome: 'disabled', target_account_id: null }]);
        await waitFor(() => !!f.sessions.get(session.id).limit_reached_at, 10_000);
      } else await nativeTurn(h, { event: 'turn_complete' });
      await waitFor(() => f.sessions.get(session.id).status !== 'running', 10_000);
      expect(f.sessions.limitSource(session.id)).toBe(kind === 'limit' ? 'hook' : null);

      // The conversation as Claude would leave it, in the shared store.
      const chat = new ClaudeTranscriptBuilder(session.id);
      if (kind === 'limit') chat.housekeeping('custom-title', { customTitle: 'Fixture' });
      else {
        chat.user('Fix the build');
        if (kind === 'unanswered')
          chat.assistant([textBlock('Usage limit reached.')], {
            stopReason: 'stop_sequence',
            extra: { isApiErrorMessage: true },
          });
        else chat.assistant([textBlock('Fixed and pushed.')]);
      }
      await chat.write(continueTranscript(source.config_dir, session.id));

      const preflight = await fetchJson(`/api/sessions/${session.id}/migrate/preflight`);
      expect(preflight.ok, JSON.stringify(preflight.value)).toBe(true);
      const answer = await fetchJson(`/api/sessions/${session.id}/migrate`, 'POST', {
        account_id: target.id,
        expected_preflight: (preflight.value as { fingerprint: string }).fingerprint,
      });
      expect(answer.status, JSON.stringify(answer.value)).toBe(200);
      expect(f.sessions.get(session.id).account_id).toBe(target.id);
      await waitFor(() => f.runtimes.ownerOf(session.id)?.runtime_id !== original.runtime_id);
      const replacement = f.runtimes.ownerOf(session.id)!;
      const expected = sends ? ['--resume', session.id, 'Continue.'] : ['--resume', session.id];
      const provider = (
        readRuntimeJson(join(runtimeDirectory(f.home, replacement.runtime_id), 'launch.json')) as {
          provider: Record<string, unknown>;
        }
      ).provider;
      expect(provider).toMatchObject({ config_dir: target.config_dir, resume_ref: session.id });
      expect(provider.prompt).toBe(sends ? 'Continue.' : undefined);
      await waitFor(() => existsSync(join(target.config_dir, `${session.id}.launch-args.json`)));
      expect(readRuntimeJson(join(target.config_dir, `${session.id}.launch-args.json`))).toEqual({
        args: expected,
        resumed: true,
      });
      if (WINDOWS) {
        // The fake itself received exactly these arguments through the real launch.
        await waitFor(() => launches(f.home).length === 2, 20_000);
        expect(launches(f.home)).toEqual([['-i'], expected]);
      }
      expect(f.events.list(session.id).filter(({ type }) => type === 'migrated')).toHaveLength(1);
      await request(`/api/sessions/${session.id}/kill`);
    },
    { agentType: 'runtime-continue-test', path: (home) => fakeClaude(home) },
  );
}

it('continues the turn a limit interrupted when the session is moved by hand', async () => {
  await switchesByHand('limit');
}, 90_000);

it('continues a turn the transcript shows unanswered when the session is moved by hand', async () => {
  await switchesByHand('unanswered');
}, 90_000);

it('sends nothing when a session whose last turn finished is moved by hand', async () => {
  await switchesByHand('settled');
}, 90_000);

/** The continue message a failed switch kept for the next Resume, read from the shared database. */
const kept = ({ f, session }: MigrationDaemon) =>
  (
    f.db.prepare('SELECT continue_pending FROM sessions WHERE id = ?').get(session.id) as {
      continue_pending: string | null;
    }
  ).continue_pending;

/** The `provider` of the launch record of the session's current owner. */
const ownerLaunch = ({ f, session }: MigrationDaemon) =>
  (
    readRuntimeJson(
      join(runtimeDirectory(f.home, f.runtimes.ownerOf(session.id)!.runtime_id), 'launch.json'),
    ) as { provider: Record<string, unknown> }
  ).provider;

/**
 * K2 (F3 of the continuity fixes): the target cannot start (signed out, a
 * dialog it leaves) and its agent ends at once, before it was ever ready. The
 * automatic switch is recorded as failed, the continue message is kept once,
 * and the next explicit Resume on the target sends it. The one after sends
 * nothing. Nothing is retried by itself.
 */
it('records a target that ends at once as a failed switch and keeps the message for one Resume', async () => {
  await liveMigration(
    async (h) => {
      const { f, fetchJson, request, source, target, session } = h;
      expectFakeClaudeFirst(f.home);
      const settings = await fetchJson(`/api/profiles/${f.profile.id}/settings`, 'PATCH', {
        autoContinue: true,
      });
      expect(settings.ok, JSON.stringify(settings.value)).toBe(true);
      // The conversation as Claude left it, dated before the switch. A target
      // that cannot start writes nothing to it, so the message is kept.
      const chat = new ClaudeTranscriptBuilder(session.id);
      chat.user('Fix the build');
      await chat.write(continueTranscript(source.config_dir, session.id));
      const original = f.runtimes.ownerOf(session.id)!;
      writeFileSync(join(target.config_dir, EXIT_AT_ONCE), '');
      const owners = f.runtimes.releaseReferences().length;

      await failTurnAtLimit(h);
      await waitFor(() => f.sessions.get(session.id).account_id === target.id, 30_000);
      // From the source's stop until the target's launch records its owner, the
      // session already reads exited with no owner, so wait for that owner first.
      const targetOwner = () =>
        f.runtimes
          .releaseReferences()
          .map(({ runtime_id }) => f.runtimes.get(runtime_id))
          .find((binding) => binding?.account_id === target.id);
      await waitFor(() => targetOwner() !== undefined, 30_000);
      // The target's owner launched with the message, and its agent ended at once.
      await waitFor(
        () =>
          targetOwner()?.state === 'exited' &&
          f.sessions.get(session.id).status === 'exited' &&
          f.runtimes.ownerOf(session.id) === null &&
          f.runtimes
            .releaseReferences()
            .every(({ runtime_id }) => f.runtimes.get(runtime_id)?.state === 'exited'),
        30_000,
      );
      // The switch watch records the failure after the owner's record ends, with
      // one transcript read bounded by LAST_TURN_WAIT_MS. A timeout fails here.
      await waitFor(
        () => f.events.list(session.id).some(({ type }) => type === 'switch_failed'),
        30_000,
      );
      expect(attempts(h)).toEqual([{ outcome: 'failed', target_account_id: target.id }]);
      expect(f.sessions.get(session.id).status).toBe('exited');
      expect(f.sessions.get(session.id).account_id).toBe(target.id);
      expect(f.runtimes.get(original.runtime_id)?.state).toBe('exited');
      expect(kept(h)).toBe(DEFAULT_AUTO_CONTINUE_TEMPLATE);
      const failed = f.events.list(session.id).filter(({ type }) => type === 'switch_failed');
      expect(failed).toHaveLength(1);
      expect(failed[0]!.payload).toMatchObject({ to_account: target.id, kept_message: true });
      if (WINDOWS) {
        await waitFor(() => launches(f.home).length === 2, 20_000);
        expect(launches(f.home)[1]).toEqual(['--resume', session.id, 'Continue.']);
      }

      // Nothing was tried again by itself: one owner more, the target's.
      expect(f.runtimes.releaseReferences()).toHaveLength(owners + 1);
      expect(f.runtimes.ownerOf(session.id)).toBeNull();

      // The target can start now. The next Resume sends the kept message once.
      rmSync(join(target.config_dir, EXIT_AT_ONCE));
      await request(`/api/sessions/${session.id}/resume`);
      await waitFor(() => f.runtimes.ownerOf(session.id) !== null, 20_000);
      expect(ownerLaunch(h)).toMatchObject({
        config_dir: target.config_dir,
        resume_ref: session.id,
        prompt: 'Continue.',
      });
      expect(kept(h)).toBeNull();
      if (WINDOWS) {
        await waitFor(() => launches(f.home).length === 3, 20_000);
        expect(launches(f.home)[2]).toEqual(['--resume', session.id, 'Continue.']);
      }
      await request(`/api/sessions/${session.id}/kill`);
      await waitFor(() => f.runtimes.ownerOf(session.id) === null, 20_000);
      await waitFor(() => f.sessions.get(session.id).status === 'exited', 20_000);

      // The one after sends nothing.
      await request(`/api/sessions/${session.id}/resume`);
      await waitFor(() => f.runtimes.ownerOf(session.id) !== null, 20_000);
      expect(ownerLaunch(h).prompt).toBeUndefined();
      if (WINDOWS) {
        await waitFor(() => launches(f.home).length === 4, 20_000);
        expect(launches(f.home)[3]).toEqual(['--resume', session.id]);
      }
      expectFakeClaudeFirst(f.home);
      await request(`/api/sessions/${session.id}/kill`);
    },
    { agentType: 'runtime-continue-test', path: (home) => fakeClaude(home) },
  );
}, 120_000);

/**
 * K2 review: the target submitted the continue message (it is in the
 * conversation) and then ended at once. The switch failed, but the message is
 * not kept: the next Resume must not send it a second time.
 */
it('keeps no message a target that ended at once may already have received', async () => {
  await liveMigration(
    async (h) => {
      const { f, fetchJson, request, source, target, session } = h;
      expectFakeClaudeFirst(f.home);
      const settings = await fetchJson(`/api/profiles/${f.profile.id}/settings`, 'PATCH', {
        autoContinue: true,
      });
      expect(settings.ok, JSON.stringify(settings.value)).toBe(true);
      const chat = new ClaudeTranscriptBuilder(session.id);
      chat.user('Fix the build');
      await chat.write(continueTranscript(source.config_dir, session.id));
      writeFileSync(join(target.config_dir, EXIT_AT_ONCE), '');
      writeFileSync(join(target.config_dir, PROMPT_RECORDED), '');

      await failTurnAtLimit(h);
      await waitFor(() => f.sessions.get(session.id).account_id === target.id, 30_000);
      await waitFor(
        () => f.events.list(session.id).some(({ type }) => type === 'switch_failed'),
        30_000,
      );
      expect(attempts(h)).toEqual([{ outcome: 'failed', target_account_id: target.id }]);
      const failed = f.events.list(session.id).filter(({ type }) => type === 'switch_failed');
      expect(failed).toHaveLength(1);
      expect(failed[0]!.payload).toMatchObject({ to_account: target.id, kept_message: false });
      expect(kept(h)).toBeNull();

      // The next Resume sends nothing.
      rmSync(join(target.config_dir, EXIT_AT_ONCE));
      rmSync(join(target.config_dir, PROMPT_RECORDED));
      await waitFor(() => f.runtimes.ownerOf(session.id) === null, 20_000);
      await request(`/api/sessions/${session.id}/resume`);
      await waitFor(() => f.runtimes.ownerOf(session.id) !== null, 20_000);
      expect(ownerLaunch(h).prompt).toBeUndefined();
      if (WINDOWS) {
        await waitFor(() => launches(f.home).length === 3, 20_000);
        expect(launches(f.home)[2]).toEqual(['--resume', session.id]);
      }
      expectFakeClaudeFirst(f.home);
      await request(`/api/sessions/${session.id}/kill`);
    },
    { agentType: 'runtime-continue-test', path: (home) => fakeClaude(home) },
  );
}, 120_000);
