import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RuntimeResponse } from '@puddle/shared';
import { checkIpcProof, initialisePrivateHome, ipcChallenge } from '@puddle/shared/node';
import { RuntimeLaunchAuthority } from '../../../src/runtime/transport/launch-authority.js';

const homes: string[] = [];
afterEach(() => {
  for (const home of homes.splice(0)) rmSync(home, { recursive: true, force: true });
});

function fixture(platform: NodeJS.Platform, { started = true } = {}) {
  const home = join(mkdtempSync(join(tmpdir(), 'puddle-launch-authority-')), '.puddle');
  homes.push(join(home, '..'));
  initialisePrivateHome(home);
  const launch = {
    identity: {
      runtime_id: randomUUID(),
      incarnation: randomUUID(),
      launch_id: randomUUID(),
      profile_id: '1111111111',
      project_id: '2222222222',
      session_id: randomUUID(),
      canonical_worktree_path: '/work',
    },
    secret: randomBytes(32).toString('hex'),
  };
  const onShutdown = vi.fn();
  const authority = new RuntimeLaunchAuthority(home, launch, platform, onShutdown);
  // Most cases describe a running owner; start-up has its own cases below.
  if (started) authority.started(true);
  const replies: RuntimeResponse[] = [];
  const answer = (request: Parameters<typeof authority.answer>[0], first = true) =>
    authority.answer(request, first, (response) => replies.push(response));
  return { home, launch, onShutdown, authority, replies, answer };
}

/**
 * Runtime protocol 1.3, the owner side: what `RuntimeHost` answers before any
 * controller authority. The owner itself starts on Windows only from S2-4, so
 * these cases exercise the same object the host delegates to, on every OS.
 */
describe('runtime launch authority', () => {
  it('answers a Windows client’s first-frame challenge with the home’s proof', () => {
    const { home, launch, replies, answer } = fixture('win32');
    const challenge = ipcChallenge();
    const id = randomUUID();
    answer({ t: 'challenge', id, challenge });
    expect(replies).toHaveLength(1);
    const reply = replies[0]!;
    expect(reply).toMatchObject({ t: 'proven', id });
    const proof = reply.t === 'proven' ? reply.proof : undefined;
    expect(checkIpcProof(home, `runtime:${launch.identity.runtime_id}`, challenge, proof)).toBe(
      true,
    );
    // Not another runtime's scope.
    expect(checkIpcProof(home, `runtime:${randomUUID()}`, challenge, proof)).toBe(false);
  });

  it('refuses a challenge that is not the first frame, so it is answered at most once', () => {
    const { replies, answer } = fixture('win32');
    answer({ t: 'challenge', id: randomUUID(), challenge: ipcChallenge() }, false);
    expect(replies).toEqual([expect.objectContaining({ t: 'error', code: 'invalid_request' })]);
  });

  it.each<NodeJS.Platform>(['linux', 'darwin'])(
    'refuses any challenge on %s and never creates the ipc-key',
    (platform) => {
      const { home, replies, answer } = fixture(platform);
      answer({ t: 'challenge', id: randomUUID(), challenge: ipcChallenge() });
      expect(replies).toEqual([expect.objectContaining({ t: 'error', code: 'invalid_request' })]);
      expect(existsSync(join(home, 'ipc-key'))).toBe(false);
    },
  );

  it.each<NodeJS.Platform>(['win32', 'linux'])(
    'stops once on a shutdown with the launch secret, and answers a repeat ok (%s)',
    (platform) => {
      const { launch, onShutdown, replies, answer } = fixture(platform);
      const request = {
        t: 'shutdown' as const,
        runtime_id: launch.identity.runtime_id,
        incarnation: launch.identity.incarnation,
        secret: launch.secret,
      };
      const order: string[] = [];
      onShutdown.mockImplementation(() => order.push(`stop after ${replies.length} replies`));
      answer({ ...request, id: randomUUID() }, false);
      answer({ ...request, id: randomUUID() });
      expect(replies.map((reply) => reply.t)).toEqual(['ok', 'ok']);
      expect(onShutdown).toHaveBeenCalledTimes(1);
      // The reply is written before the stop begins.
      expect(order).toEqual(['stop after 1 replies']);
    },
  );

  it('answers a shutdown during start-up at once and acts on it once start-up succeeds', () => {
    const { launch, onShutdown, authority, replies, answer } = fixture('win32', {
      started: false,
    });
    const request = {
      t: 'shutdown' as const,
      runtime_id: launch.identity.runtime_id,
      incarnation: launch.identity.incarnation,
      secret: launch.secret,
    };
    answer({ ...request, id: randomUUID() });
    answer({ ...request, id: randomUUID() });
    expect(replies.map((reply) => reply.t)).toEqual(['ok', 'ok']);
    expect(onShutdown).not.toHaveBeenCalled();
    authority.started(true);
    expect(onShutdown).toHaveBeenCalledTimes(1);
    // Neither a repeated start-up report nor another request runs it again.
    authority.started(true);
    answer({ ...request, id: randomUUID() });
    expect(onShutdown).toHaveBeenCalledTimes(1);
  });

  it('drops a shutdown that arrived during a start-up that then failed', () => {
    const { launch, onShutdown, authority, replies, answer } = fixture('linux', {
      started: false,
    });
    answer({
      t: 'shutdown',
      id: randomUUID(),
      runtime_id: launch.identity.runtime_id,
      incarnation: launch.identity.incarnation,
      secret: launch.secret,
    });
    expect(replies.map((reply) => reply.t)).toEqual(['ok']);
    authority.started(false);
    authority.started(true);
    expect(onShutdown).not.toHaveBeenCalled();
  });

  it('refuses a shutdown without the exact secret, runtime and incarnation, with no effect', () => {
    const { launch, onShutdown, replies, answer } = fixture('win32');
    const request = {
      t: 'shutdown' as const,
      runtime_id: launch.identity.runtime_id,
      incarnation: launch.identity.incarnation,
      secret: launch.secret,
    };
    answer({ ...request, id: randomUUID(), secret: '0'.repeat(64) });
    answer({ ...request, id: randomUUID(), incarnation: randomUUID() });
    answer({ ...request, id: randomUUID(), runtime_id: randomUUID() });
    expect(replies.map((reply) => (reply.t === 'error' ? reply.code : reply.t))).toEqual([
      'unauthorised',
      'unauthorised',
      'unauthorised',
    ]);
    expect(onShutdown).not.toHaveBeenCalled();
  });

  it('checks hello’s launch authority the same way', () => {
    const { launch, authority } = fixture('linux');
    const ids = {
      runtime_id: launch.identity.runtime_id,
      incarnation: launch.identity.incarnation,
    };
    expect(authority.authorises({ ...ids, secret: launch.secret })).toBe(true);
    expect(authority.authorises({ ...ids, secret: 'f'.repeat(64) })).toBe(false);
    expect(authority.authorises({ ...ids, incarnation: randomUUID(), secret: launch.secret })).toBe(
      false,
    );
  });
});
