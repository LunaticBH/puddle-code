import { randomUUID } from 'node:crypto';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { hostShutdownReviewSchema } from '@puddle/shared';
import {
  HostShutdownReviewer,
  SHUTDOWN_REVIEW_DEADLINE_MS,
  hostShutdownFacts,
} from '../../../src/host/shutdown/review.js';
import { shutdownFixture } from '../../helpers/host-shutdown.js';

// The review must never start a process: every spawning entry point throws.
vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  const refuse = () => {
    throw new Error('The shut down review must not spawn a process');
  };
  return {
    ...actual,
    spawn: refuse,
    spawnSync: refuse,
    exec: refuse,
    execSync: refuse,
    execFile: refuse,
    execFileSync: refuse,
    fork: refuse,
  };
});

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const close of cleanups.splice(0).reverse()) close();
  vi.useRealTimers();
});

it('names each owner with its kind, working state, hint and huddle lifecycle', async () => {
  const f = shutdownFixture(['huddle', 'agent', 'agent', 'terminal', 'terminal']);
  const [huddle, working, idle, plain, hinted] = f.rows;
  f.sessions.get(working!.active_session_id)!.status = 'running';
  f.sessions.get(hinted!.active_session_id)!.detected_agent_type = 'claude-code';
  const { review } = await f.reviewer.inspect(() => true);
  expect(hostShutdownReviewSchema.parse(review)).toEqual(review);
  const by = (id: string) => review.owners.find((owner) => owner.session_id === id)!;
  expect(by(huddle!.active_session_id)).toMatchObject({
    kind: 'huddle',
    working: false,
    huddle_lifecycle: 'armed',
    blocker: null,
  });
  expect(by(working!.active_session_id)).toMatchObject({ kind: 'agent', working: true });
  expect(by(idle!.active_session_id)).toMatchObject({ kind: 'agent', working: false });
  expect(by(plain!.active_session_id)).toMatchObject({ working: false, agent_hint: null });
  expect(by(hinted!.active_session_id)).toMatchObject({
    working: true,
    agent_hint: 'claude-code',
  });
  expect(review).toMatchObject({
    availability: 'ready',
    supervisor: 'systemd',
    connector: 'running',
    daemon_work: { programmes: 1 },
  });
});

it('bounds a title of astral characters by UTF-16 length without splitting a pair', async () => {
  const f = shutdownFixture(['agent', 'terminal']);
  const [agent, terminal] = f.rows;
  // 150 emoji are 300 UTF-16 code units: more than the schema's 256.
  f.sessions.get(agent!.active_session_id)!.title = '\u{1F600}'.repeat(150);
  f.sessions.get(terminal!.active_session_id)!.title = `a${'\u{1F600}'.repeat(200)}`;
  f.sessions.get(terminal!.active_session_id)!.detected_agent_type = '\u{1F600}'.repeat(40);
  const { review } = await f.reviewer.inspect(() => true);
  const by = (id: string) => review.owners.find((owner) => owner.session_id === id)!;
  expect(by(agent!.active_session_id).title).toBe('\u{1F600}'.repeat(128));
  expect(by(terminal!.active_session_id).title).toBe(`a${'\u{1F600}'.repeat(127)}`);
  expect(by(terminal!.active_session_id).agent_hint).toBe('\u{1F600}'.repeat(32));
});

it('reports unsaved, unavailable and pending owners as blockers', async () => {
  const f = shutdownFixture(['agent', 'agent', 'terminal']);
  const [unsaved, gone, pending] = f.rows;
  f.states.get(unsaved!.active_session_id)!.journal.persistence_pending = true;
  f.states.delete(gone!.active_session_id);
  f.requested.add(pending!.runtime_id);
  const { review } = await f.reviewer.inspect(() => true);
  expect(review.owners.map((owner) => owner.blocker)).toEqual([
    'unsaved',
    'unavailable',
    'stop_pending',
  ]);
});

it('reports an owner that does not answer within the deadline as unavailable', async () => {
  vi.useFakeTimers();
  const f = shutdownFixture(['agent', 'agent']);
  f.inspect.mockImplementationOnce(() => new Promise(() => {}));
  const pending = f.reviewer.inspect(() => true);
  await vi.advanceTimersByTimeAsync(SHUTDOWN_REVIEW_DEADLINE_MS);
  const { review } = await pending;
  expect(review.owners.map((owner) => owner.blocker)).toEqual(['unavailable', null]);
});

it('keeps its fingerprint stable and changes it with an owner impact', async () => {
  const f = shutdownFixture(['agent', 'terminal']);
  const first = await f.reviewer.inspect(() => true);
  const second = await f.reviewer.inspect(() => true);
  expect(second.review.fingerprint).toBe(first.review.fingerprint);
  expect(second.review.review_id).not.toBe(first.review.review_id);
  const state = f.states.get(f.rows[1]!.active_session_id)!;
  state.terminals.push({ ...state.terminals[0]!, term: 'shell-1', generation: randomUUID() });
  const third = await f.reviewer.inspect(() => true);
  expect(third.review.fingerprint).not.toBe(first.review.fingerprint);
});

it('refuses a review whose inventory changed while it ran', async () => {
  const f = shutdownFixture(['agent']);
  f.inspect.mockImplementationOnce(async (session) => {
    f.setLive([...f.rows, { ...f.rows[0]!, runtime_id: randomUUID() }]);
    return f.states.get(session)!;
  });
  await expect(f.reviewer.inspect(() => true)).rejects.toThrow(/changed/);
});

it('bounds the inventory before inspecting any owner', async () => {
  const f = shutdownFixture(['agent']);
  f.setLive(Array.from({ length: 1025 }, () => f.rows[0]!));
  await expect(f.reviewer.inspect(() => true)).rejects.toThrow(/limit/);
  expect(f.inspect).not.toHaveBeenCalled();
});

it('requires authority before and after inspecting', async () => {
  const f = shutdownFixture(['agent']);
  await expect(f.reviewer.inspect(() => false)).rejects.toThrow(/authority/);
  expect(f.inspect).not.toHaveBeenCalled();
  let authorised = true;
  f.inspect.mockImplementationOnce(async (session) => {
    authorised = false;
    return f.states.get(session)!;
  });
  await expect(f.reviewer.inspect(() => authorised)).rejects.toThrow(/authority/);
});

it('reads host facts from files and sockets without starting a process', async () => {
  const home = mkdtempSync(join(tmpdir(), 'puddle-shutdown-review-'));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  const facts = hostShutdownFacts(home);
  await expect(facts.supervisor()).rejects.toThrow();
  writeFileSync(join(home, 'supervisor'), 'launchd\n');
  chmodSync(join(home, 'supervisor'), 0o600);
  expect(await facts.supervisor()).toBe('launchd');
  expect(await facts.connector()).toBe('absent');
  const f = shutdownFixture(['agent']);
  const reviewer = new HostShutdownReviewer({ ...f.deps, ...facts });
  const { review } = await reviewer.inspect(() => true);
  expect(review).toMatchObject({ supervisor: 'launchd', connector: 'absent' });
});
