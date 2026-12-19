/**
 * A real history grant store (memory and history M12a) over fake runtime
 * bindings and real launch records in a temporary home, for tests of the
 * agent history routes (M12b). Tokens and reply keys are synthetic and kept
 * in `secrets`, so a test can check that none leaks.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { RuntimeLaunch } from '@puddle/shared';
import type { RuntimeBinding } from '../../src/db/stores/runtimes.js';
import { HISTORY_ROUTE_FILE, historyRouteSchema } from '../../src/history/route-file.js';
import { runtimeBindingIdentity } from '../../src/runtime/transport/connections.js';
import { HistoryGrants } from '../../src/security/history-grants.js';

export interface GrantWorld {
  home: string;
  grants: HistoryGrants;
  /** Every token and reply key the store made. */
  secrets: string[];
  logs: string[];
  /** A session runtime of `profile` with a launch record, granted and attached. */
  runtime(profile: string, options?: { conversation?: number | null }): Promise<GrantedRuntime>;
  /** Attaches `runtime` again: its token rotates. */
  reattach(runtime: string): Promise<{ token: string; reply: string }>;
  binding(runtime: string): RuntimeBinding | undefined;
  dispose(): Promise<void>;
}

export interface GrantedRuntime {
  id: string;
  token: string;
  reply: string;
}

/** A store listening on `port`, granting every interactive session runtime. */
export function grantWorld(port: number): GrantWorld {
  const home = mkdtempSync(join(tmpdir(), 'puddle-agent-history-'));
  mkdirSync(join(home, 'runtimes'), { mode: 0o700 });
  const bindings = new Map<string, RuntimeBinding>();
  const secrets: string[] = [];
  const logs: string[] = [];
  const remember = (value: string) => {
    secrets.push(value);
    return value;
  };
  const grants = new HistoryGrants({
    home,
    runtimes: {
      get: (id) => bindings.get(id) ?? null,
      automatedLaunch: () => null,
    },
    declaresHistorySkill: () => true,
    enabled: () => true,
    token: () => remember(`ph_${randomBytes(32).toString('hex')}`),
    reply: () => remember(`phr_${randomBytes(32).toString('hex')}`),
    log: (line) => logs.push(line),
  });
  grants.listening(port);
  const route = (id: string) =>
    historyRouteSchema.parse(
      JSON.parse(readFileSync(join(home, 'runtimes', id, HISTORY_ROUTE_FILE), 'utf8')),
    );
  return {
    home,
    grants,
    secrets,
    logs,
    async runtime(profile, options = {}) {
      const id = randomUUID();
      const binding = {
        role: 'session',
        runtime_id: id,
        incarnation: randomUUID(),
        launch_id: randomUUID(),
        launch_fingerprint: 'a'.repeat(64),
        profile_id: profile,
        project_id: 'cccccccccc',
        launch_session_id: randomUUID(),
        active_session_id: randomUUID(),
        active_segment_id: null,
        account_id: 1,
        agent_type: 'runtime-test',
        canonical_worktree_path: home,
        conversation_id: options.conversation ?? null,
        build: 'runtime-test',
        protocol_major: 1,
        protocol_minor: 0,
        release_path: home,
        state: 'running',
        event_cursor: 0,
        created_at: new Date().toISOString(),
        ended_at: null,
      } as RuntimeBinding;
      bindings.set(id, binding);
      const launch: RuntimeLaunch = {
        format: 1,
        identity: runtimeBindingIdentity(binding),
        secret: randomBytes(32).toString('hex'),
        main: { file: process.execPath, args: [], cwd: home, env: {}, cols: 80, rows: 24 },
        provider: {
          id: 'runtime-test',
          mode: 'interactive',
          config_dir: home,
          skip_permissions: false,
        },
      };
      mkdirSync(join(home, 'runtimes', id), { mode: 0o700 });
      writeFileSync(join(home, 'runtimes', id, 'launch.json'), JSON.stringify(launch), {
        mode: 0o600,
      });
      grants.attached(id);
      await grants.settled();
      const file = route(id);
      return { id, token: file.token, reply: file.reply };
    },
    async reattach(id) {
      grants.attached(id);
      await grants.settled();
      const file = route(id);
      return { token: file.token, reply: file.reply };
    },
    binding: (id) => bindings.get(id),
    async dispose() {
      await grants.close();
      rmSync(home, { recursive: true, force: true });
    },
  };
}
