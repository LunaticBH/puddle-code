import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { migrationPreflightSchema, sessionSchema } from '@puddle/shared';
import { readRuntimeJson, runtimeDirectory } from '../../../src/runtime/ownership/storage.js';
import { ended, liveMigration } from '../../helpers/runtime-migration-daemon.js';
import { fixtureLine, terminal } from '../../helpers/runtime-fixture.js';
import { waitFor } from '../../helpers/daemon-fixtures.js';

const WINDOWS = process.platform === 'win32';
/** The job's command as the check before a switch lists it. */
const isJob = (command: string) =>
  WINDOWS ? /\bpuddle-migration-job\.js\b/.test(command) : command === 'sleep 6013';

/**
 * Windows: asks a job this test started to end through its `stop` file, waits
 * until it says it ended (or its pid has), and always removes its folder. A
 * failed wait is thrown only when the test itself has not already failed, so
 * it never hides that failure.
 */
async function endJob(dir: string, stop: string, pid: number | undefined, failed: boolean) {
  try {
    writeFileSync(stop, '');
    // The switch's stop may already have ended it.
    if (pid !== undefined) await waitFor(() => existsSync(`${stop}.ended`) || ended(pid), 10_000);
  } catch (error) {
    if (!failed) throw error;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/**
 * A long-lived background job typed into the agent terminal: `sleep` in
 * `/bin/sh` on POSIX, as before. On Windows the terminal is Node's REPL, so
 * the job is a hidden Node child that ends by itself once its `stop` file
 * exists, or after two minutes. `stop` ends it on POSIX by its pid, as before,
 * and on Windows only through that file, never by a pid Windows may reuse.
 */
function backgroundJob() {
  if (!WINDOWS)
    return {
      line: fixtureLine('sleep 6013 &\n', ''),
      async stop(pid: number | undefined) {
        if (pid && !ended(pid)) process.kill(pid, 'SIGKILL');
      },
    };
  const dir = mkdtempSync(join(tmpdir(), 'puddle-migration-job-'));
  const script = join(dir, 'puddle-migration-job.js');
  const stop = join(dir, 'stop');
  writeFileSync(
    script,
    "const fs=require('node:fs'),f=process.argv[2];" +
      "setInterval(()=>{if(fs.existsSync(f)){fs.writeFileSync(f+'.ended','');process.exit(0)}},100);" +
      'setTimeout(()=>process.exit(0),12e4)',
  );
  return {
    line: fixtureLine(
      '',
      `void require('node:child_process').spawn(process.execPath, [${JSON.stringify(script)}, ${JSON.stringify(stop)}], { stdio: 'ignore', windowsHide: true })`,
    ),
    stop: (pid: number | undefined, failed: boolean) => endJob(dir, stop, pid || undefined, failed),
  };
}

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
    let failed = false;
    const background = backgroundJob();
    try {
      const reviewed = await preflight();
      expect(reviewed).toMatchObject({ reason: null, processes: [] });
      await type(background.line);
      // Past the daemon's five-second threshold, so the job is in the fingerprint.
      let current = await preflight();
      const deadline = Date.now() + 20_000;
      for (;;) {
        const job = current.processes?.find(({ command }) => isJob(command));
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
    } catch (error) {
      failed = true;
      throw error;
    } finally {
      await background.stop(sleeper, failed);
    }
  });
}, 90_000);

// R2 of the long chat run: the dialog's list is read once, so a listed command
// can end while it is open. The switch then refuses the old review, stops
// nothing, and the dialog reads the list again.
it('refuses a review whose listed long-lived job has since ended, stopping nothing', async () => {
  await liveMigration(async ({ f, fetchJson, request, source, target, session, type }) => {
    const original = f.runtimes.ownerOf(session.id)!;
    const preflight = async () => {
      const { ok, value } = await fetchJson(`/api/sessions/${session.id}/migrate/preflight`);
      expect(ok, JSON.stringify(value)).toBe(true);
      return migrationPreflightSchema.parse(value);
    };
    const dir = mkdtempSync(join(tmpdir(), 'puddle-migration-ended-'));
    const script = join(dir, 'puddle-ended-job.js');
    const stop = join(dir, 'stop');
    // It ends by itself once `stop` exists, or after two minutes, on every OS.
    writeFileSync(
      script,
      "const fs=require('node:fs'),f=process.argv[2];" +
        "setInterval(()=>{if(fs.existsSync(f)){fs.writeFileSync(f+'.ended','');process.exit(0)}},100);" +
        'setTimeout(()=>process.exit(0),12e4)',
    );
    const isEndedJob = (command: string) => command.includes('puddle-ended-job.js');
    let pid: number | undefined;
    try {
      await type(
        fixtureLine(
          `'${process.execPath}' '${script}' '${stop}' &\n`,
          `void require('node:child_process').spawn(process.execPath, [${JSON.stringify(script)}, ${JSON.stringify(stop)}], { stdio: 'ignore', windowsHide: true })`,
        ),
      );
      // Past the five-second threshold, so the job is in the reviewed fingerprint.
      let reviewed = await preflight();
      const deadline = Date.now() + 20_000;
      for (;;) {
        const job = reviewed.processes?.find(({ command }) => isEndedJob(command));
        pid = job?.pid ?? pid;
        if (job && (job.elapsed_seconds ?? 0) >= 6) break;
        if (Date.now() > deadline) throw new Error(JSON.stringify(reviewed));
        await new Promise((resolve) => setTimeout(resolve, 250));
        reviewed = await preflight();
      }
      // The job ends while the dialog shows it.
      writeFileSync(stop, '');
      await waitFor(() => existsSync(`${stop}.ended`), 10_000);
      // Until the check no longer lists its command. On POSIX `/bin/sh` reaps a
      // background job only at its next command, so until then `ps` lists the
      // job's pid as `[node] <defunct>`, which is not this command.
      for (const until = Date.now() + 10_000; ;) {
        if (!(await preflight()).processes?.some(({ command }) => isEndedJob(command))) break;
        if (Date.now() > until) throw new Error('the ended job is still listed');
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const stale = await fetchJson(`/api/sessions/${session.id}/migrate`, 'POST', {
        account_id: target.id,
        expected_preflight: reviewed.fingerprint,
      });
      expect(stale.status, JSON.stringify(stale.value)).toBe(409);
      expect((stale.value as { error: { code: string } }).error.code).toBe(
        'migration_review_changed',
      );
      expect(f.runtimes.get(original.runtime_id)?.state).toBe('running');
      expect(f.runtimes.ownerOf(session.id)?.runtime_id).toBe(original.runtime_id);
      expect(f.sessions.get(session.id).account_id).toBe(source.id);
      await request(`/api/sessions/${session.id}/kill`);
    } finally {
      writeFileSync(stop, '');
      rmSync(dir, { recursive: true, force: true });
    }
  });
}, 90_000);

// Windows only: Windows never re-parents an orphan, so a programme whose
// launcher has exited is below no terminal root, and only the console it is on
// (read by the ConPTY helper) ties it to the session. POSIX re-parents it to
// init, where a hang-up does not end it, so it is not the session's work there.
it.runIf(WINDOWS)(
  'lists by name a console programme whose launcher has exited, and switches when asked',
  async () => {
    await liveMigration(async ({ f, fetchJson, request, source, target, session, type }) => {
      const original = f.runtimes.ownerOf(session.id)!;
      const preflight = async () => {
        const { ok, value } = await fetchJson(`/api/sessions/${session.id}/migrate/preflight`);
        expect(ok, JSON.stringify(value)).toBe(true);
        return migrationPreflightSchema.parse(value);
      };
      expect(await preflight()).toMatchObject({ reason: null, processes: [] });
      const dir = mkdtempSync(join(tmpdir(), 'puddle-migration-console-'));
      const stop = join(dir, 'stop');
      const script = join(dir, 'puddle-console-programme.js');
      // It marks its start with its pid, and ends by itself, marking that too,
      // once `stop` exists (or after two minutes).
      writeFileSync(
        script,
        "const fs=require('node:fs'),f=process.argv[2];fs.writeFileSync(f+'.started',String(process.pid));" +
          "setInterval(()=>{if(fs.existsSync(f)){fs.writeFileSync(f+'.ended','');process.exit(0)}},100);" +
          'setTimeout(()=>process.exit(0),12e4)',
      );
      // The terminal's REPL starts cmd.exe on its console (an inherited handle
      // keeps libuv from giving it a hidden one), cmd starts the programme
      // there, and once the programme has started the REPL ends cmd by the
      // handle it holds. The programme is then an orphan on that console. cmd
      // is the launcher because a Node launcher's own job would end the
      // programme with it.
      const line = `""${process.execPath}" "${script}" "${stop}""`;
      const started = `${stop}.started`;
      let pid: number | undefined;
      let failed = false;
      try {
        await type(
          fixtureLine(
            '',
            `void ((c, t) => (t = setInterval(() => { if (require('node:fs').existsSync(${JSON.stringify(started)})) { clearInterval(t); c.kill(); } }, 50)))(require('node:child_process').spawn('cmd.exe', ['/d', '/s', '/c', ${JSON.stringify(line)}], { stdio: ['ignore', 'inherit', 'inherit'], windowsHide: true, windowsVerbatimArguments: true }))`,
          ),
        );
        // Listed by name once its launcher has gone, and long-lived enough to
        // be in the fingerprint.
        let current = await preflight();
        const deadline = Date.now() + 20_000;
        for (;;) {
          if (pid === undefined && existsSync(`${stop}.started`))
            pid = Number(readFileSync(`${stop}.started`, 'utf8'));
          const entry = current.processes?.find((item) => item.pid === pid);
          const launcherGone = !current.processes?.some(({ command }) => /^cmd\b/i.test(command));
          if (entry && launcherGone && (entry.elapsed_seconds ?? 0) >= 6) {
            expect(entry).toMatchObject({ term: 'agent', kind: 'process' });
            expect(entry.command).toContain('puddle-console-programme.js');
            break;
          }
          if (Date.now() > deadline)
            throw new Error(
              JSON.stringify({
                current,
                pid,
                running: pid === undefined ? null : !ended(pid),
                ended: existsSync(`${stop}.ended`),
              }),
            );
          await new Promise((resolve) => setTimeout(resolve, 250));
          current = await preflight();
        }
        expect(current.reason).toBeNull();
        expect(f.sessions.get(session.id).account_id).toBe(source.id);

        // Asked with that review, the switch goes ahead.
        let confirmed = await preflight();
        for (let again = await preflight(); again.fingerprint !== confirmed.fingerprint;) {
          confirmed = again;
          again = await preflight();
        }
        expect(confirmed.processes?.map(({ pid: listed }) => listed)).toContain(pid);
        const switched = await fetchJson(`/api/sessions/${session.id}/migrate`, 'POST', {
          account_id: target.id,
          expected_preflight: confirmed.fingerprint,
        });
        expect(switched.status, JSON.stringify(switched.value)).toBe(200);
        expect(sessionSchema.parse(switched.value).account_id).toBe(target.id);
        expect(f.runtimes.get(original.runtime_id)?.state).toBe('exited');
        expect(f.runtimes.ownerOf(session.id)?.runtime_id).not.toBe(original.runtime_id);
        await request(`/api/sessions/${session.id}/kill`);
      } catch (error) {
        failed = true;
        throw error;
      } finally {
        // The stop that closed its console may already have ended it.
        await endJob(dir, stop, pid, failed);
      }
    });
  },
  90_000,
);
