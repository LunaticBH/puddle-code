import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { migrationPreflightSchema, type Session } from '@puddle/shared';
import type { RuntimeBinding } from '../../../src/db/stores/runtimes.js';
import {
  computeMigrationPreflight,
  type PreflightOptions,
} from '../../../src/sessions/migration/preflight.js';
import { placement } from '../../helpers/runtime-placement.js';
import { fixtureLine, setup, terminal, waitForSnapshot } from '../../helpers/runtime-fixture.js';

const WINDOWS = process.platform === 'win32';
/**
 * The background job typed into the agent terminal: `/bin/sh` on POSIX, Node's
 * REPL on Windows, where it is a hidden child that ends by itself after two
 * minutes should the test stop before it ends it.
 */
const JOB = fixtureLine(
  'sleep 6011 &\n',
  "globalThis.puddleJob = require('node:child_process').spawn(process.execPath, ['-e', 'setTimeout(()=>{},12e4)'], { stdio: 'ignore', windowsHide: true })",
);
const isJob = (command: string) =>
  WINDOWS ? command === 'node -e setTimeout(()=>{},12e4)' : command === 'sleep 6011';

/**
 * A real owner and the host's real process table (`ps`, or the shared
 * Windows table): a background job in the agent shell.
 */
describe('migration preflight against a live owner', () => {
  it('lists a long-running child of the agent terminal and leaves young ones out of the fingerprint', async () => {
    const { launch, client } = await setup('interactive');
    await client.request({ t: 'inspect' });
    const binding = client.state!.binding!;
    const session = {
      id: binding.session_id,
      kind: 'agent',
      status: 'waiting_input',
      account_id: 1,
      agent_session_ref: 'ref',
      worktree_path: launch.identity.canonical_worktree_path,
    } as Session;
    const owner = {
      runtime_id: launch.identity.runtime_id,
      incarnation: launch.identity.incarnation,
      launch_id: launch.identity.launch_id,
      active_session_id: binding.session_id,
      active_segment_id: binding.segment_id,
    } as RuntimeBinding;
    const compute = async (options: PreflightOptions = {}) => {
      await client.request({ t: 'inspect' });
      return migrationPreflightSchema.parse(
        await computeMigrationPreflight({ session, owner, state: client.state, mcp: [] }, options),
      );
    };
    const idle = await compute();
    expect(idle).toMatchObject({ processes: [], reason: null, busy: false });
    let sleeper: number | undefined;
    try {
      await client.request({
        placement: placement(client),
        t: 'input',
        term: 'agent',
        generation: terminal(client.state).generation,
        source: 'human',
        data: JOB,
      });
      const listed = await vi.waitFor(
        async () => {
          const preflight = await compute({ youngSeconds: 3600 });
          const entry = preflight.processes?.find(({ command }) => isJob(command));
          expect(entry).toBeDefined();
          return { preflight, entry: entry! };
        },
        { timeout: 10_000, interval: 50 },
      );
      sleeper = listed.entry.pid;
      expect(listed.entry).toMatchObject({ term: 'agent', kind: 'process' });
      expect(listed.entry.elapsed_seconds).toEqual(expect.any(Number));
      // Still young under this threshold, so the reviewed impact is unchanged.
      expect(listed.preflight.fingerprint).toBe(idle.fingerprint);
      // Long-lived once nothing counts as young.
      expect((await compute({ youngSeconds: 0 })).fingerprint).not.toBe(idle.fingerprint);
    } finally {
      if (WINDOWS) {
        // Ended through the handle the REPL holds, never by a looked-up pid.
        await client.request({
          placement: placement(client),
          t: 'input',
          term: 'agent',
          generation: terminal(client.state).generation,
          source: 'human',
          data: fixtureLine('', 'globalThis.puddleJob?.kill()'),
        });
        await vi.waitFor(
          async () =>
            expect((await compute()).processes?.some(({ command }) => isJob(command))).toBe(false),
          { timeout: 10_000, interval: 100 },
        );
      } else if (sleeper) process.kill(sleeper, 'SIGKILL');
    }
  }, 30_000);

  // Windows only: Windows never re-parents an orphan, so a process whose
  // launcher exited is below no terminal root, and only the console it is on
  // says whether a stop ends it (the ConPTY helper reads that). POSIX
  // re-parents it to init, where a hang-up does not end it, and its `ps` rows
  // have no creation time.
  it.skipIf(!WINDOWS)(
    'lists by name a console programme whose launcher has exited, and leaves the terminal answering',
    async () => {
      const { launch, client } = await setup('interactive');
      await client.request({ t: 'inspect' });
      const binding = client.state!.binding!;
      const session = {
        id: binding.session_id,
        kind: 'agent',
        status: 'waiting_input',
        account_id: 1,
        agent_session_ref: 'ref',
        worktree_path: launch.identity.canonical_worktree_path,
      } as Session;
      const owner = {
        runtime_id: launch.identity.runtime_id,
        incarnation: launch.identity.incarnation,
        launch_id: launch.identity.launch_id,
        active_session_id: binding.session_id,
        active_segment_id: binding.segment_id,
      } as RuntimeBinding;
      const compute = async (options: PreflightOptions = {}) => {
        await client.request({ t: 'inspect' });
        return migrationPreflightSchema.parse(
          await computeMigrationPreflight(
            { session, owner, state: client.state, mcp: [] },
            options,
          ),
        );
      };
      const type = (data: string) =>
        client.request({
          placement: placement(client),
          t: 'input',
          term: 'agent',
          generation: terminal(client.state).generation,
          source: 'human',
          data,
        });
      expect(await compute()).toMatchObject({ processes: [], reason: null });
      const dir = mkdtempSync(join(tmpdir(), 'puddle-preflight-console-'));
      const stop = join(dir, 'stop');
      const script = join(dir, 'orphan.js');
      // It marks its start with its pid, and ends by itself, marking that too,
      // once `stop` exists (or after two minutes).
      writeFileSync(
        script,
        "const fs=require('node:fs'),f=process.argv[2];fs.writeFileSync(f+'.started',String(process.pid));" +
          "setInterval(()=>{if(fs.existsSync(f)){fs.writeFileSync(f+'.ended','');process.exit(0)}},100);" +
          'setTimeout(()=>process.exit(0),12e4)',
      );
      // `cmd /c start /b`: cmd shares the terminal's console (an inherited
      // handle keeps libuv from giving it a hidden one), starts node there
      // outside any job, and exits, so node is an orphan on that console.
      const started = `start "" /b "${process.execPath}" "${script}" "${stop}"`;
      try {
        await type(
          fixtureLine(
            '',
            `void require('node:child_process').spawn('cmd.exe', ['/d', '/c', ${JSON.stringify(started)}], { stdio: 'inherit', windowsHide: true, windowsVerbatimArguments: true })`,
          ),
        );
        const listed = await vi.waitFor(
          async () => {
            expect(existsSync(`${stop}.started`)).toBe(true);
            const pid = Number(readFileSync(`${stop}.started`, 'utf8'));
            const preflight = await compute({ youngSeconds: 0 });
            expect(preflight.reason).toBeNull();
            // Its launcher has exited.
            expect(preflight.processes?.some(({ command }) => /^cmd\b/i.test(command))).toBe(false);
            const entry = preflight.processes?.find((item) => item.pid === pid);
            expect(entry).toBeDefined();
            return { preflight, entry: entry! };
          },
          { timeout: 15_000, interval: 100 },
        );
        expect(listed.entry).toMatchObject({ term: 'agent', kind: 'process' });
        expect(listed.entry.command).toContain('orphan.js');
        // The recheck in the stop queue sees the same impact.
        expect((await compute({ youngSeconds: 0 })).fingerprint).toBe(listed.preflight.fingerprint);
        // Without the helper, the orphan rule cannot place it and fails closed.
        expect(await compute({ consoles: async () => null })).toMatchObject({
          processes: null,
          reason: 'inspection_failed',
        });
        // Reading the console typed nothing there: the terminal still answers.
        await type(fixtureLine('echo still-answers\n', "console.log('still-'+'answers')"));
        await waitForSnapshot(client, terminal(client.state).generation, 'still-answers');
      } finally {
        writeFileSync(stop, '');
        if (existsSync(`${stop}.started`))
          await vi.waitFor(() => expect(existsSync(`${stop}.ended`)).toBe(true), {
            timeout: 10_000,
            interval: 100,
          });
        rmSync(dir, { recursive: true, force: true });
      }
    },
    40_000,
  );

  it.skipIf(!WINDOWS)(
    'does not refuse for a detached programme whose launcher has exited, which a stop leaves running',
    async () => {
      const { launch, client } = await setup('interactive');
      await client.request({ t: 'inspect' });
      const binding = client.state!.binding!;
      const session = {
        id: binding.session_id,
        kind: 'agent',
        status: 'waiting_input',
        account_id: 1,
        agent_session_ref: 'ref',
        worktree_path: launch.identity.canonical_worktree_path,
      } as Session;
      const owner = {
        runtime_id: launch.identity.runtime_id,
        incarnation: launch.identity.incarnation,
        launch_id: launch.identity.launch_id,
        active_session_id: binding.session_id,
        active_segment_id: binding.segment_id,
      } as RuntimeBinding;
      const compute = async (options: PreflightOptions = {}) => {
        await client.request({ t: 'inspect' });
        return migrationPreflightSchema.parse(
          await computeMigrationPreflight(
            { session, owner, state: client.state, mcp: [] },
            options,
          ),
        );
      };
      expect(await compute()).toMatchObject({ processes: [], reason: null });
      const dir = mkdtempSync(join(tmpdir(), 'puddle-preflight-orphan-'));
      const stop = join(dir, 'stop');
      // The orphan marks its start, and ends by itself, marking that too, once `stop`
      // exists (or after two minutes). It is detached, so it is on no terminal's
      // console and a stop leaves it running: it is not the session's work.
      const orphan = `const fs=require('node:fs'),f=process.argv[1];fs.writeFileSync(f+'.started','');setInterval(()=>{if(fs.existsSync(f)){fs.writeFileSync(f+'.ended','');process.exit(0)}},100);setTimeout(()=>process.exit(0),12e4)`;
      const launcher = `require('node:child_process').spawn(process.execPath,['-e',${JSON.stringify(orphan)},${JSON.stringify(stop)}],{stdio:'ignore',windowsHide:true,detached:true}).unref()`;
      try {
        await client.request({
          placement: placement(client),
          t: 'input',
          term: 'agent',
          generation: terminal(client.state).generation,
          source: 'human',
          data: fixtureLine(
            '',
            `require('node:child_process').spawn(process.execPath, ['-e', ${JSON.stringify(launcher)}], { stdio: 'ignore', windowsHide: true })`,
          ),
        });
        // Once it runs and its launcher has gone, nothing is the session's.
        await vi.waitFor(
          async () => {
            expect(existsSync(`${stop}.started`)).toBe(true);
            expect(await compute()).toMatchObject({ processes: [], reason: null });
          },
          { timeout: 10_000, interval: 100 },
        );
        expect(existsSync(`${stop}.ended`)).toBe(false);
        // Without the helper, the orphan rule cannot tell its console and fails closed.
        expect(await compute({ consoles: async () => null })).toMatchObject({
          processes: null,
          reason: 'inspection_failed',
        });
      } finally {
        writeFileSync(stop, '');
        if (existsSync(`${stop}.started`))
          await vi.waitFor(() => expect(existsSync(`${stop}.ended`)).toBe(true), {
            timeout: 10_000,
            interval: 100,
          });
        await vi.waitFor(async () => expect(await compute()).toMatchObject({ reason: null }), {
          timeout: 10_000,
          interval: 100,
        });
        rmSync(dir, { recursive: true, force: true });
      }
    },
    30_000,
  );
});
