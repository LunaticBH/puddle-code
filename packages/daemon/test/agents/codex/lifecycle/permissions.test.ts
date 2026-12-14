import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CodexForkViewer } from '../../../../src/agents/codex/lifecycle/fork-viewer.js';
import {
  RuntimeBufferBudget,
  type RuntimeByteAllowance,
} from '../../../../src/runtime/resources/budget.js';
import { codexBridgeFixture } from '../../../helpers/agents/codex.js';

// K25: the lifecycle bridge sets a thread's permissions through the app-server
// request itself (ThreadStartParams/ThreadResumeParams/ThreadForkParams
// `approvalPolicy` and `sandbox`, app-server-protocol v2/thread.rs at
// rust-v0.177.4), never through a TUI flag Codex 0.154+ refuses remotely.
const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const REF = '019a2c4e-5f60-7a81-92b3-c4d5e6f70812';
const BYPASS = '--dangerously-bypass-approvals-and-sandbox';

type Fixture = Awaited<ReturnType<typeof codexBridgeFixture>>;

async function bridge(
  version: string,
  skipPermissions: boolean,
  args: string[],
  allowance?: RuntimeByteAllowance,
) {
  const f = await codexBridgeFixture(allowance, { version, skipPermissions, args });
  cleanups.push(() => f.close());
  return f;
}

/** Every frame the client received, flattened, for one id. */
function answers(f: Fixture, id: number): Array<Record<string, unknown>> {
  return f.received
    .flatMap((frame) => (Array.isArray(frame) ? frame : [frame]))
    .filter(
      (message): message is Record<string, unknown> =>
        typeof message === 'object' && message !== null && (message as { id?: unknown }).id === id,
    );
}

/** What the fake app-server received, one parsed frame per entry. */
function upstream(f: Fixture): unknown[] {
  const file = join(f.directory, 'upstream.jsonl');
  if (!existsSync(file)) return [];
  return readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as unknown);
}

function upstreamMessages(f: Fixture): Array<Record<string, unknown>> {
  return upstream(f).flatMap((frame) =>
    (Array.isArray(frame) ? frame : [frame]).filter(
      (message): message is Record<string, unknown> =>
        typeof message === 'object' && message !== null,
    ),
  );
}

/** The client's view: replies arrive in the frames the fake server batched. */
function answered(f: Fixture, id: number): Record<string, unknown> | undefined {
  return f.received
    .flatMap((frame) => (Array.isArray(frame) ? frame : [frame]))
    .find(
      (message): message is Record<string, unknown> =>
        typeof message === 'object' && message !== null && (message as { id?: unknown }).id === id,
    );
}

function reply(f: Fixture, messages: unknown[]) {
  f.socket.send(JSON.stringify({ method: 'fixture/batch', params: { messages } }));
}

const fullAccess = { approvalPolicy: 'never', sandbox: { type: 'dangerFullAccess' } };
const prompts = {
  approvalPolicy: 'on-request',
  sandbox: { type: 'workspaceWrite', writableRoots: [], networkAccess: false },
};

describe('Codex 0.154+ through the lifecycle bridge', () => {
  it.each([true, false])(
    'passes no refused permission override to a remote resume (skip %s)',
    async (skip) => {
      const f = await bridge(
        '0.177.4',
        skip,
        skip ? ['resume', BYPASS, REF, 'carry on'] : ['resume', REF, 'carry on'],
      );
      expect(f.resource.args).not.toContain(BYPASS);
      expect(f.resource.args.slice(-3)).toEqual(['resume', REF, 'carry on']);
      expect(f.resource.args.slice(0, 1)).toEqual(['--remote']);
    },
  );

  it('passes no refused permission override to a fresh remote launch with skip on', async () => {
    const f = await bridge('0.177.4', true, [BYPASS, 'first prompt']);
    expect(f.resource.args).not.toContain(BYPASS);
    expect(f.resource.args.at(-1)).toBe('first prompt');
  });

  it.each(['thread/start', 'thread/resume', 'thread/fork'])(
    'sets Full Access with approvals never on %s for a skip session',
    async (method) => {
      const f = await bridge('0.177.4', true, []);
      f.socket.send(
        JSON.stringify({
          id: 9,
          method,
          params: { threadId: REF, approvalPolicy: 'on-request', permissions: 'workspace' },
        }),
      );
      await vi.waitFor(() =>
        expect(upstreamMessages(f).find((message) => message['id'] === 9)).toBeDefined(),
      );
      expect(upstreamMessages(f).find((message) => message['id'] === 9)).toEqual({
        id: 9,
        method,
        params: { threadId: REF, approvalPolicy: 'never', sandbox: 'danger-full-access' },
      });
    },
  );

  it('rewrites each request of a batched frame and keeps it batched', async () => {
    const f = await bridge('0.177.4', true, []);
    f.socket.send(
      JSON.stringify([
        { id: 1, method: 'thread/resume', params: { threadId: REF } },
        { id: 2, method: 'model/list', params: {} },
      ]),
    );
    await vi.waitFor(() => expect(upstream(f).some((frame) => Array.isArray(frame))).toBe(true));
    expect(upstream(f).find((frame) => Array.isArray(frame))).toEqual([
      {
        id: 1,
        method: 'thread/resume',
        params: { threadId: REF, approvalPolicy: 'never', sandbox: 'danger-full-access' },
      },
      { id: 2, method: 'model/list', params: {} },
    ]);
  });

  it('forwards a skip-off resume unchanged, so Codex restores the thread’s own settings', async () => {
    const f = await bridge('0.177.4', false, []);
    const request = { id: 4, method: 'thread/resume', params: { threadId: REF } };
    f.socket.send(JSON.stringify(request));
    await vi.waitFor(() =>
      expect(upstreamMessages(f).find((message) => message['id'] === 4)).toEqual(request),
    );
  });

  it.each([
    ['skip on, the thread kept prompts', true, prompts, /did not confirm Full Access/],
    ['skip off, the thread runs without prompts', false, fullAccess, /has skip-permissions off/],
  ])(
    'refuses a resume whose confirmed permissions differ from the session (%s)',
    async (_case, skip, settings, message) => {
      const f = await bridge('0.177.4', skip, []);
      f.socket.send(JSON.stringify({ id: 5, method: 'thread/resume', params: { threadId: REF } }));
      reply(f, [{ id: 5, result: { thread: { id: REF }, ...settings } }]);
      await vi.waitFor(() => expect(answered(f, 5)).toBeDefined());
      const answer = answered(f, 5) as {
        error?: { message?: string };
        result?: unknown;
      };
      expect(answer.result).toBeUndefined();
      expect(answer.error?.message).toMatch(message);
      // Codex keeps no Puddle-opened writer, and Puddle binds nothing.
      await vi.waitFor(() =>
        expect(upstreamMessages(f)).toContainEqual({
          id: 'puddle:permission-release:' + REF,
          method: 'thread/unsubscribe',
          params: { threadId: REF },
        }),
      );
      expect(f.signals.some((signal) => 'event' in signal)).toBe(false);
    },
  );

  it.each([
    ['skip on', true, fullAccess],
    ['skip off', false, prompts],
  ])('opens a resume whose confirmed permissions match (%s)', async (_case, skip, settings) => {
    const f = await bridge('0.177.4', skip, []);
    f.socket.send(JSON.stringify({ id: 6, method: 'thread/resume', params: { threadId: REF } }));
    reply(f, [{ id: 6, result: { thread: { id: REF }, ...settings } }]);
    await vi.waitFor(() =>
      expect(f.signals).toContainEqual(
        expect.objectContaining({ event: 'session_start', agent_session_ref: REF }),
      ),
    );
    expect(answered(f, 6)).toMatchObject({
      result: { thread: { id: REF } },
    });
  });

  // K25 review: a pass that refused a reply and then ran out of capacity is
  // retried. The retry must forward the refusal, never the original bytes.
  it.each([
    ['skip on, the thread kept prompts', true, prompts, fullAccess, /did not confirm Full Access/],
    [
      'skip off, the thread runs without prompts',
      false,
      fullAccess,
      prompts,
      /has skip-permissions off/,
    ],
  ])(
    'keeps a refusal when the pass that made it is retried (%s)',
    async (_case, skip, refusedSettings, otherSettings, message) => {
      const budget = new RuntimeBufferBudget({ bytes: 64 * 1024 * 1024, count: 1000 });
      let denied = 0;
      let denials = 0;
      const f = await bridge('0.177.4', skip, [], {
        reserve: (bytes) => {
          if (bytes === denied) {
            denials++;
            return null;
          }
          return budget.reserve(bytes);
        },
      });
      // The second thread's session_start is admitted after the refusal loop
      // ran, so its denial makes the pass return and wait for capacity.
      denied =
        4 *
          Buffer.byteLength(
            JSON.stringify({
              nonce: f.nonce,
              event: 'session_start',
              agent_session_ref: 'other',
              cwd: f.directory,
              source: 'startup',
            }),
          ) +
        512;
      f.socket.send(
        JSON.stringify([
          { id: 5, method: 'thread/resume', params: { threadId: REF } },
          { id: 7, method: 'thread/start', params: {} },
          {
            method: 'fixture/batch',
            params: {
              messages: [
                { id: 5, result: { thread: { id: REF }, ...refusedSettings } },
                { id: 7, result: { thread: { id: 'other' }, ...otherSettings } },
              ],
            },
          },
        ]),
      );
      await vi.waitFor(() =>
        expect(upstreamMessages(f)).toContainEqual(
          expect.objectContaining({ id: 'puddle:permission-release:' + REF }),
        ),
      );
      await vi.waitFor(() => expect(denials).toBeGreaterThan(0));
      expect(f.received).toEqual([]);
      denied = 0;
      await vi.waitFor(() => expect(answered(f, 7)).toBeDefined());
      // The client only ever sees the refusal, once, and the thread is released once.
      const fives = answers(f, 5);
      expect(fives).toHaveLength(1);
      expect(fives[0]!['result']).toBeUndefined();
      expect((fives[0]!['error'] as { message?: string }).message).toMatch(message);
      expect(
        upstreamMessages(f).filter((entry) => entry['id'] === 'puddle:permission-release:' + REF),
      ).toHaveLength(1);
      await vi.waitFor(() =>
        expect(f.signals).toContainEqual(
          expect.objectContaining({ event: 'session_start', agent_session_ref: 'other' }),
        ),
      );
      expect(
        f.signals.some(
          (signal) => 'agent_session_ref' in signal && signal.agent_session_ref === REF,
        ),
      ).toBe(false);
    },
  );
});

describe('Codex before 0.154 through the lifecycle bridge', () => {
  it('keeps the bypass flag, which its remote resume still accepts', async () => {
    const f = await bridge('0.153.4', true, ['resume', BYPASS, REF]);
    expect(f.resource.args.slice(-3)).toEqual(['resume', BYPASS, REF]);
  });

  it('forwards requests and replies as before', async () => {
    const f = await bridge('0.153.4', true, []);
    const request = { id: 3, method: 'thread/resume', params: { threadId: REF } };
    f.socket.send(JSON.stringify(request));
    await vi.waitFor(() =>
      expect(upstreamMessages(f).find((message) => message['id'] === 3)).toEqual(request),
    );
    reply(f, [{ id: 3, result: { thread: { id: REF }, ...prompts } }]);
    await vi.waitFor(() =>
      expect(answered(f, 3)).toMatchObject({
        result: { thread: { id: REF } },
      }),
    );
  });
});

describe('the POSIX fork viewer (Codex 0.172+)', () => {
  it('replays the source resume with no permission override, which the bridge sets', () => {
    const viewer = new CodexForkViewer({ directory: '/unused', fresh: true, ready() {} });
    const command = viewer.command('ws://127.0.0.1:1', '/work', 'thread_unload_delay_secs=0', [
      'resume',
      REF,
    ]);
    expect(command.args.join('\n')).not.toContain(BYPASS);
    expect(command.args).not.toContain('skip');
    expect(command.args.slice(-2)).toEqual(['resume', REF]);
  });
});
