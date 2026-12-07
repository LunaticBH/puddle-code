import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { afterEach, expect, it, vi } from 'vitest';
import {
  RUNTIME_PROTOCOL_VERSION,
  type RuntimeEventPage,
  type RuntimePrompt,
  type RuntimeState,
  type RuntimeTerminal,
} from '@puddle/shared';
import type { RuntimeClient } from '../../../src/runtime/transport/client.js';
import type { PromptEvent } from '../../../src/runtime/controller/prompts.js';
import { runtimeDatabase } from '../../helpers/runtime-database.js';

/**
 * The open permission prompt of the owner serving a placement (roadmap
 * chat-mode C23): held in daemon memory only, shown on that placement alone,
 * and announced to the browser whenever it changes.
 */
type Fixture = ReturnType<typeof runtimeDatabase>;
const open: Fixture[] = [];
afterEach(async () => {
  for (const f of open.splice(0)) {
    await f.reconciler.close();
    f.db.close();
  }
});

const ownerAgent = {
  provider: 'runtime-test',
  native_sync: 'full' as const,
  status: 'waiting_input' as const,
  agent_session_ref: null,
  control_ready: true,
  sidecar_pids: [],
  hidden_ports: [],
};

function scriptedOwner(f: Fixture, override: (segment: string) => Partial<RuntimeState>) {
  const main: RuntimeTerminal = {
    term: 'agent',
    generation: randomUUID(),
    pid: 42,
    exit_code: null,
    cols: 80,
    rows: 24,
  };
  const replay: RuntimeEventPage = {
    events: [{ t: 'terminal-created', cursor: 1, terminal: main }],
    through: 1,
    more: false,
    gap: false,
    journal: { cursor: 1, acknowledged: 0, lost_through: 0, persistence_pending: false },
  };
  const request = vi.fn(async (message: { t: string }) => {
    if (message.t === 'events') return { t: 'events', id: randomUUID(), page: replay };
    if (message.t === 'inspect') {
      const segment = f.runtimes.get(f.binding.runtime_id)!.active_segment_id!;
      const state: RuntimeState = {
        identity: f.launch.identity,
        build: 'runtime-test',
        protocol: RUNTIME_PROTOCOL_VERSION,
        state: 'running',
        terminals: [main],
        event_cursor: 1,
        command_cursor: 0,
        persistence_pending: false,
        journal: replay.journal,
        agent: ownerAgent,
        turn: null,
        environment: {
          enabled: true,
          count: Object.keys(f.sessions.getEnv(f.session.id)).length,
        },
        binding: null,
        history: {
          current: { id: segment, start_cursor: 0, agent_session_ref: null },
          pending_checkpoints: 0,
          gap: false,
        },
        ...override(segment),
      };
      return { t: 'state', id: randomUUID(), state };
    }
    return { t: 'ok', id: randomUUID() };
  });
  return Object.assign(new EventEmitter(), { request }) as unknown as RuntimeClient;
}

const promptOn = (segment: string, fields: Partial<RuntimePrompt> = {}): RuntimePrompt => ({
  id: randomUUID(),
  segment_id: segment,
  opened_at: '2026-12-07T10:00:00.000Z',
  kind: 'permission',
  tool_name: 'Bash',
  input_sha256: 'a'.repeat(64),
  input_bytes: 30,
  preview: { tool: 'Bash', command: 'npm run deploy-secret-step' },
  fingerprint: 'npm run deploy-secret-step',
  ...fields,
});

/** What the browser sees: the owner's prompt without its segment and fingerprint. */
const shown = (prompt: RuntimePrompt) => {
  const { segment_id: _segment, fingerprint: _fingerprint, ...rest } = prompt;
  return rest;
};

async function attached(state: (segment: string) => Partial<RuntimeState>) {
  const f = runtimeDatabase('interactive');
  open.push(f);
  const events: PromptEvent[] = [];
  f.reconciler.on('prompt', (event: PromptEvent) => events.push(event));
  const owner = scriptedOwner(f, state);
  await f.reconciler.attach(f.binding.runtime_id, owner);
  return { f, events, owner };
}

it('shows a reporting owner’s prompt on its placement and announces each change once', async () => {
  let current: RuntimePrompt | null = null;
  const { f, events } = await attached(() => ({
    agent: { ...ownerAgent, prompt_events: 1 },
    prompt: current,
  }));
  const id = f.session.id;
  // Known, none open.
  expect(f.reconciler.settled(f.binding.runtime_id)).toBe(true);
  expect(f.reconciler.prompts.pending(id)).toBeNull();
  expect(events).toEqual([{ session: id, pending_prompt: null }]);
  const first = promptOn(f.binding.active_segment_id!);
  current = first;
  await f.reconciler.refresh(f.binding.runtime_id);
  expect(f.reconciler.prompts.pending(id)).toEqual(shown(first));
  expect(f.reconciler.prompts.pending(id)).not.toHaveProperty('fingerprint');
  // The same prompt observed again announces nothing.
  await f.reconciler.refresh(f.binding.runtime_id);
  // A cleared prompt is announced as null.
  current = null;
  await f.reconciler.refresh(f.binding.runtime_id);
  expect(f.reconciler.prompts.pending(id)).toBeNull();
  expect(events).toEqual([
    { session: id, pending_prompt: null },
    { session: id, pending_prompt: shown(first) },
    { session: id, pending_prompt: null },
  ]);
});

it.each([
  ['an owner that does not report prompts', { agent: ownerAgent }],
  ['an owner that omits the field', { agent: { ...ownerAgent, prompt_events: 1 as const } }],
  [
    'a prompt without the capability',
    { agent: ownerAgent, prompt: promptOn(randomUUID()) as RuntimePrompt | null },
  ],
])('reads %s as prompts unknown', async (_name, state) => {
  const { f, events } = await attached(() => state as Partial<RuntimeState>);
  expect(f.reconciler.settled(f.binding.runtime_id)).toBe(true);
  expect(f.reconciler.prompts.pending(f.session.id)).toBeUndefined();
  expect(events).toEqual([]);
});

it('refuses a prompt that names a segment other than the active one', async () => {
  const { f, events } = await attached(() => ({
    agent: { ...ownerAgent, prompt_events: 1 },
    prompt: promptOn(randomUUID()),
  }));
  expect(f.reconciler.settled(f.binding.runtime_id)).toBe(false);
  expect(f.reconciler.prompts.pending(f.session.id)).toBeUndefined();
  expect(events).toEqual([]);
});

it('reads prompts as unknown again when a later pass fails', async () => {
  // A recorded "none open" must not outlive a pass that could not be applied:
  // the dialog the owner reported may be open.
  let current: (segment: string) => RuntimePrompt | null = () => null;
  const { f, events } = await attached((segment) => ({
    agent: { ...ownerAgent, prompt_events: 1 },
    prompt: current(segment),
  }));
  const id = f.session.id;
  expect(f.reconciler.prompts.pending(id)).toBeNull();
  current = () => promptOn(randomUUID());
  await f.reconciler.refresh(f.binding.runtime_id);
  expect(f.reconciler.settled(f.binding.runtime_id)).toBe(false);
  expect(f.reconciler.prompts.pending(id)).toBeUndefined();
  expect(events).toEqual([{ session: id, pending_prompt: null }, { session: id }]);
  // A completed pass makes the prompt known again.
  current = (segment) => promptOn(segment);
  await f.reconciler.refresh(f.binding.runtime_id);
  expect(f.reconciler.prompts.pending(id)).toMatchObject({ kind: 'permission' });
});

it('hides a prompt from an owner that no longer serves the placement', async () => {
  const { f } = await attached((segment) => ({
    agent: { ...ownerAgent, prompt_events: 1 },
    prompt: promptOn(segment),
  }));
  const id = f.session.id;
  const visible = f.reconciler.prompts.pending(id);
  expect(visible).toMatchObject({ kind: 'permission', tool_name: 'Bash' });
  // A later launch selects another owner for the placement.
  f.db.prepare('UPDATE terminal_placements SET runtime_id = NULL WHERE session_id = ?').run(id);
  expect(f.reconciler.prompts.pending(id)).toBeUndefined();
  f.db
    .prepare('UPDATE terminal_placements SET runtime_id = ? WHERE session_id = ?')
    .run(f.binding.runtime_id, id);
  expect(f.reconciler.prompts.pending(id)).toEqual(visible);
  // The owner moved to another segment, or serves another placement now.
  const other = f.sessions.create({
    id: randomUUID(),
    project_id: f.session.project_id,
    account_id: f.session.account_id,
    worktree_path: f.session.worktree_path,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    branch_owned: false,
    kind: 'agent',
    agent_type: f.session.agent_type,
    title: null,
    skip_permissions: false,
  });
  for (const [column, value] of [
    ['active_segment_id', randomUUID()],
    ['active_session_id', other.id],
  ] as const) {
    const before = f.runtimes.get(f.binding.runtime_id)![column];
    f.db
      .prepare(`UPDATE runtime_bindings SET ${column} = ? WHERE runtime_id = ?`)
      .run(value, f.binding.runtime_id);
    expect(f.reconciler.prompts.pending(id), column).toBeUndefined();
    f.db
      .prepare(`UPDATE runtime_bindings SET ${column} = ? WHERE runtime_id = ?`)
      .run(before, f.binding.runtime_id);
    expect(f.reconciler.prompts.pending(id)).toEqual(visible);
  }
  // A prompt never outlives its owner, and a deliberate stop ends it.
  f.db
    .prepare("UPDATE runtime_bindings SET state = 'exited' WHERE runtime_id = ?")
    .run(f.binding.runtime_id);
  expect(f.reconciler.prompts.pending(id)).toBeUndefined();
  f.db
    .prepare("UPDATE runtime_bindings SET state = 'running' WHERE runtime_id = ?")
    .run(f.binding.runtime_id);
  f.runtimes.requestStop(f.binding.runtime_id, id, f.binding.active_segment_id!);
  expect(f.reconciler.prompts.pending(id)).toBeUndefined();
});

it('hides a prompt on an archived session', async () => {
  const { f } = await attached((segment) => ({
    agent: { ...ownerAgent, prompt_events: 1 },
    prompt: promptOn(segment),
  }));
  expect(f.reconciler.prompts.pending(f.session.id)).toBeDefined();
  f.sessions.setStatus(f.session.id, 'archived');
  expect(f.reconciler.prompts.pending(f.session.id)).toBeUndefined();
});

it('announces prompts unknown once the owner disconnects or stops reporting them', async () => {
  let reporting = true;
  const { f, events, owner } = await attached((segment) => ({
    agent: reporting ? { ...ownerAgent, prompt_events: 1 } : ownerAgent,
    prompt: reporting ? promptOn(segment) : undefined,
  }));
  const id = f.session.id;
  expect(events).toHaveLength(1);
  // Losing exact lifecycle delivery withdraws the capability.
  reporting = false;
  await f.reconciler.refresh(f.binding.runtime_id);
  expect(f.reconciler.prompts.pending(id)).toBeUndefined();
  expect(events.at(-1)).toEqual({ session: id });
  reporting = true;
  await f.reconciler.refresh(f.binding.runtime_id);
  expect(f.reconciler.prompts.pending(id)).toBeDefined();
  owner.emit('disconnected');
  expect(f.reconciler.prompts.pending(id)).toBeUndefined();
  expect(events.at(-1)).toEqual({ session: id });
  expect(events).toHaveLength(4);
});
