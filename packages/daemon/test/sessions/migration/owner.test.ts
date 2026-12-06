import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migrationPreflightSchema, sessionSchema } from '@puddle/shared';
import { readRuntimeJson, runtimeDirectory } from '../../../src/runtime/ownership/storage.js';
import { ended, liveMigration } from '../../helpers/runtime-migration-daemon.js';
import { terminal } from '../../helpers/runtime-fixture.js';
import { waitFor } from '../../helpers/daemon-fixtures.js';

it('migrates a live independent provider only after its owner, shell and sidecar exit, preserving its exact transcript', async () => {
  await liveMigration(async ({ f, request, state, source, target, session }) => {
    const original = f.runtimes.ownerOf(session.id)!;
    const oldShell = terminal(state(original.runtime_id)).pid!;
    const oldOwner = (
      readRuntimeJson(
        join(runtimeDirectory(f.home, original.runtime_id), 'test-supervisor-pid.json'),
      ) as { pid: number }
    ).pid;
    const oldSidecar = (
      readRuntimeJson(join(source.config_dir, `${session.id}.signals.json`)) as { pid: number }
    ).pid;
    const migrated = sessionSchema.parse(
      await request(`/api/sessions/${session.id}/migrate`, { account_id: target.id }),
    );
    expect(migrated).toMatchObject({
      id: session.id,
      account_id: target.id,
      agent_session_ref: session.id,
      conversation_id: session.conversation_id,
      worktree_path: session.worktree_path,
      branch: session.branch,
    });
    expect(f.runtimes.get(original.runtime_id)?.state).toBe('exited');
    await waitFor(() => [oldOwner, oldShell, oldSidecar].every(ended));
    const replacement = f.runtimes.ownerOf(session.id)!;
    expect(replacement.runtime_id).not.toBe(original.runtime_id);
    expect(replacement.account_id).toBe(target.id);
    expect(terminal(state(replacement.runtime_id)).pid).not.toBe(oldShell);
    expect(readRuntimeJson(join(target.config_dir, `${session.id}.migration.json`))).toEqual({
      ref: session.id,
      resumed: true,
    });
    expect(readRuntimeJson(join(target.config_dir, `${session.id}.conversation.json`))).toEqual({
      ref: session.id,
      transcript: 'preserved',
    });
    expect(
      readRuntimeJson(join(runtimeDirectory(f.home, replacement.runtime_id), 'launch.json')),
    ).toMatchObject({
      provider: { config_dir: target.config_dir, resume_ref: session.id },
    });
    expect(f.events.list(session.id).filter(({ type }) => type === 'migrated')).toHaveLength(1);
    await request(`/api/sessions/${session.id}/kill`);
  });
}, 60_000);

it('accepts the route preflight in the stop review of a live owner and refuses it once a long-lived job starts', async () => {
  await liveMigration(async ({ f, fetchJson, request, source, target, session, type }) => {
    const original = f.runtimes.ownerOf(session.id)!;
    const preflight = async () => {
      const { ok, value } = await fetchJson(`/api/sessions/${session.id}/migrate/preflight`);
      expect(ok, JSON.stringify(value)).toBe(true);
      return migrationPreflightSchema.parse(value);
    };
    const migrate = (fingerprint: string) =>
      fetchJson(`/api/sessions/${session.id}/migrate`, 'POST', {
        account_id: target.id,
        expected_preflight: fingerprint,
      });
    let sleeper: number | undefined;
    try {
      const reviewed = await preflight();
      expect(reviewed).toMatchObject({ reason: null, processes: [] });
      await type('sleep 6013 &\n');
      // Past the daemon's five-second threshold, so the job is in the fingerprint.
      let current = await preflight();
      const deadline = Date.now() + 20_000;
      for (;;) {
        const job = current.processes?.find(({ command }) => command === 'sleep 6013');
        sleeper = job?.pid ?? sleeper;
        if (job && (job.elapsed_seconds ?? 0) >= 6) break;
        if (Date.now() > deadline) throw new Error(JSON.stringify(current));
        await new Promise((resolve) => setTimeout(resolve, 250));
        current = await preflight();
      }
      expect(current.fingerprint).not.toBe(reviewed.fingerprint);
      const stale = await migrate(reviewed.fingerprint);
      expect(stale.status, JSON.stringify(stale.value)).toBe(409);
      expect((stale.value as { error: { code: string } }).error.code).toBe(
        'migration_review_changed',
      );
      expect(f.runtimes.get(original.runtime_id)?.state).toBe('running');
      expect(f.runtimes.ownerOf(session.id)?.runtime_id).toBe(original.runtime_id);
      expect(f.sessions.get(session.id).account_id).toBe(source.id);
      expect(ended(sleeper!)).toBe(false);

      // Reviewed again with the job listed, the same session switches.
      let confirmed = await preflight();
      for (let again = await preflight(); again.fingerprint !== confirmed.fingerprint;) {
        confirmed = again;
        again = await preflight();
      }
      const switched = await migrate(confirmed.fingerprint);
      expect(switched.status, JSON.stringify(switched.value)).toBe(200);
      expect(sessionSchema.parse(switched.value).account_id).toBe(target.id);
      expect(f.runtimes.get(original.runtime_id)?.state).toBe('exited');
      expect(f.runtimes.ownerOf(session.id)?.runtime_id).not.toBe(original.runtime_id);
      await request(`/api/sessions/${session.id}/kill`);
    } finally {
      if (sleeper && !ended(sleeper)) process.kill(sleeper, 'SIGKILL');
    }
  });
}, 90_000);
