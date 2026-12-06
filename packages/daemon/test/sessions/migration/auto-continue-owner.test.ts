import { randomUUID } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { DEFAULT_AUTO_CONTINUE_TEMPLATE } from '@puddle/shared';
import { resolvePaths } from '../../../src/paths.js';
import { readRuntimeJson, runtimeDirectory } from '../../../src/runtime/ownership/storage.js';
import { waitFor } from '../../helpers/daemon-fixtures.js';
import { CONTINUE_STORE_KEY, continueTranscript } from '../../helpers/runtime-continue-adapter.js';
import { liveMigration, type MigrationDaemon } from '../../helpers/runtime-migration-daemon.js';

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

/** Writes the fake `claude` and returns the daemon's PATH with it first. */
function fakeClaude(home: string): string {
  for (const directory of [...SYSTEM_PATH, ...DEFAULT_AGENT_FOLDERS])
    expect(existsSync(join(directory, 'claude')), `${directory}/claude must not exist`).toBe(false);
  const bin = join(home, 'bin');
  mkdirSync(bin, { mode: 0o700 });
  // Without this the daemon would search the default agent folders before `bin`.
  const configFile = resolvePaths(home).configFile;
  const config = existsSync(configFile)
    ? (JSON.parse(readFileSync(configFile, 'utf8')) as Record<string, unknown>)
    : {};
  writeFileSync(configFile, JSON.stringify({ ...config, agentPath: bin }, null, 2) + '\n');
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

/** Posts native turn signals to the source owner, as Claude's turn hook does. */
async function failTurnAtLimit({ f, source, session }: MigrationDaemon) {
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
  // `StopFailure` gives `error: "rate_limit"` for a usage limit and the hook
  // forwards `error_details || error` (claude-code/control.ts).
  await send({ turn_id: turn, event: 'turn_failed', error: 'rate_limit' });
}

const attempts = (h: MigrationDaemon) =>
  h.f.db
    .prepare('SELECT outcome, target_account_id FROM auto_continue_attempts WHERE session_id = ?')
    .all(h.session.id) as Array<{ outcome: string; target_account_id: number | null }>;

it('moves a session whose turn failed at its usage limit to the other account with the continue message', async () => {
  await liveMigration(
    async (h) => {
      const { f, fetchJson, request, source, target, session } = h;
      expectFakeClaudeFirst(f.home);
      expect(session.agent_session_ref).toBe(session.id);
      const settings = await fetchJson(`/api/profiles/${f.profile.id}/settings`, 'PATCH', {
        autoContinue: true,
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
          prompt: DEFAULT_AUTO_CONTINUE_TEMPLATE,
        },
      });
      await waitFor(() => existsSync(join(target.config_dir, `${session.id}.launch-args.json`)));
      expect(readRuntimeJson(join(target.config_dir, `${session.id}.launch-args.json`))).toEqual({
        args: ['--resume', session.id, DEFAULT_AUTO_CONTINUE_TEMPLATE],
        resumed: true,
      });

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
    { agentType: 'runtime-continue-test', path: fakeClaude },
  );
}, 90_000);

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
    { agentType: 'runtime-continue-test', path: fakeClaude },
  );
}, 90_000);
