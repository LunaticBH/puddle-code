import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { Duplex } from 'node:stream';
import { afterEach, describe, expect, it } from 'vitest';
import {
  HOST_SHUTDOWN_INTRODUCED,
  PROTOCOL_VERSION,
  SELF_PROTOCOL,
  controlRequestSchema,
  controlResponseSchema,
  launcherProvenSchema,
  launcherRequestSchema,
  launcherShutdownResponseSchema,
} from '../../src/index.js';
import {
  HostControlClient,
  homeHostProof,
  requestHostShutdown,
} from '../../src/node/host-control.js';
import { initialisePrivateHome, ipcPath, ipcProof } from '../../src/node/security.js';
import { forkPeer, versionFixture } from '../helpers/version.js';

/**
 * Fork 72: a Windows client sends a challenge with `open` (and
 * `shutdown`) and believes a host control server only once it answers with
 * the home's proof. These run on every OS with an injected platform and a
 * fake channel. POSIX frames stay byte for byte what they were.
 */

const temporary: string[] = [];
afterEach(() => {
  for (const path of temporary.splice(0)) rmSync(path, { recursive: true, force: true });
});
function home(): string {
  const parent = mkdtempSync(join(tmpdir(), 'puddle-host-proof-'));
  temporary.push(parent);
  const path = join(parent, '.puddle');
  initialisePrivateHome(path);
  return path;
}

/** A channel whose frames are recorded and whose answers the test writes. */
function fakeChannel() {
  const frames: string[] = [];
  const channel = new Duplex({
    read() {},
    write(chunk: Buffer, _encoding, callback) {
      frames.push(String(chunk));
      callback();
    },
  });
  return {
    channel,
    frames,
    answer: (message: object) => channel.push(JSON.stringify(message) + '\n'),
    request: () => JSON.parse(frames[0]!) as Record<string, unknown>,
  };
}

const version = versionFixture({ version: 'fixture' });
const authority = (extra: object = {}) => ({
  t: 'authority',
  generation: '00000000-0000-4000-8000-000000000000',
  token: `cn_${'a'.repeat(64)}`,
  validForMs: 45_000,
  port: 7434,
  version,
  ...extra,
});
const tick = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('host control schemas at fork 72', () => {
  it('accepts the challenge, shutdown, proof and launcher frames, and still reads older ones', () => {
    const challenge = 'c'.repeat(64);
    expect(controlRequestSchema.parse({ t: 'open', challenge })).toEqual({ t: 'open', challenge });
    expect(controlRequestSchema.parse({ t: 'open' })).toEqual({ t: 'open' });
    expect(controlRequestSchema.parse({ t: 'shutdown', challenge }).t).toBe('shutdown');
    expect(controlRequestSchema.safeParse({ t: 'open', challenge: 'short' }).success).toBe(false);
    expect(controlResponseSchema.parse(authority({ proof: 'd'.repeat(64) })).t).toBe('authority');
    expect(controlResponseSchema.parse(authority()).t).toBe('authority');
    expect(controlResponseSchema.parse({ t: 'shutting_down', proof: 'd'.repeat(64) }).t).toBe(
      'shutting_down',
    );
    expect(
      controlResponseSchema.parse({ t: 'error', code: 'unavailable', proof: 'd'.repeat(64) }).t,
    ).toBe('error');
    expect(
      controlResponseSchema.parse({ t: 'inspection', port: 1, version, liveSessions: 0 }).t,
    ).toBe('inspection');
    expect(launcherRequestSchema.parse({ t: 'invite', secret: 's' }).t).toBe('invite');
    expect(launcherRequestSchema.parse({ t: 'shutdown' }).t).toBe('shutdown');
    expect(launcherRequestSchema.parse({ t: 'challenge', challenge }).t).toBe('challenge');
    expect(launcherProvenSchema.parse({ t: 'proven', proof: 'd'.repeat(64) }).t).toBe('proven');
    expect(launcherShutdownResponseSchema.parse({ t: 'stopping' })).toEqual({ t: 'stopping' });
    expect(HOST_SHUTDOWN_INTRODUCED).toEqual({ fork: 72 });
  });
});

describe('HostControlClient with a server proof', () => {
  it('sends POSIX open frames exactly as before, with no challenge', async () => {
    const at = home();
    expect(homeHostProof(at, 'linux')).toBeUndefined();
    expect(homeHostProof(at, 'darwin')).toBeUndefined();
    const fake = fakeChannel();
    const client = new HostControlClient(async () => fake.channel, false);
    const ready = client.establish();
    await tick();
    expect(fake.frames).toEqual(['{"t":"open"}\n']);
    fake.answer(authority());
    await ready;
    expect(client.state).toBe('ready');
    client.close();
  });

  it('believes a Windows server that answers with the home proof', async () => {
    const at = home();
    const fake = fakeChannel();
    const client = new HostControlClient(
      async () => fake.channel,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      homeHostProof(at, 'win32'),
    );
    const ready = client.establish();
    await tick();
    const challenge = fake.request().challenge as string;
    expect(fake.request()).toEqual({ t: 'open', challenge });
    fake.answer(authority({ proof: ipcProof(at, 'host', challenge) }));
    await ready;
    expect(client.state).toBe('ready');
    expect(client.credential()).toBe(`cn_${'a'.repeat(64)}`);
    expect(client.participate([])).toBe(true);
    expect(JSON.parse(fake.frames[1]!)).toEqual({ t: 'renew', resources: [] });
    client.close();
  });

  for (const [name, answer] of [
    ['no proof', () => authority()],
    ['a wrong proof', () => authority({ proof: 'e'.repeat(64) })],
    [
      'another scope’s proof',
      (at: string, c: string) => authority({ proof: ipcProof(at, 'supervisor', c) }),
    ],
    ['an error without a proof', () => ({ t: 'error', code: 'unavailable' })],
    [
      'an older protocol without a proof',
      () => authority({ version: { version: 'old', protocol: { major: 27, minor: 0 } } }),
    ],
  ] as const) {
    it(`refuses a Windows server that answers with ${name} and writes nothing more`, async () => {
      const at = home();
      const fake = fakeChannel();
      const client = new HostControlClient(
        async () => fake.channel,
        false,
        undefined,
        undefined,
        undefined,
        undefined,
        homeHostProof(at, 'win32'),
      );
      const ready = client.establish();
      await tick();
      const challenge = fake.request().challenge as string;
      fake.answer(answer(at, challenge));
      await expect(ready).rejects.toThrow("not served by this home's daemon");
      expect(client.state).toBe('upstream_unavailable');
      expect(client.generation).toBeNull();
      expect(() => client.credential()).toThrow();
      expect(client.participate([])).toBe(false);
      expect(fake.frames).toHaveLength(1);
      expect(fake.channel.destroyed).toBe(true);
      client.close();
      // close() writes its `close` frame only to a live channel.
      expect(fake.frames).toHaveLength(1);
    });
  }

  it('sends nothing more to a Windows server that stays silent', async () => {
    const at = home();
    const fake = fakeChannel();
    const client = new HostControlClient(
      async () => fake.channel,
      false,
      undefined,
      undefined,
      undefined,
      undefined,
      homeHostProof(at, 'win32'),
    );
    const ready = client.establish().catch((error: Error) => error);
    await tick();
    expect(client.participate([])).toBe(false);
    expect(client.state).not.toBe('ready');
    expect(fake.frames).toHaveLength(1);
    fake.channel.destroy();
    expect(await ready).toBeInstanceOf(Error);
    expect(fake.frames).toHaveLength(1);
    client.close();
  });
});

describe('requestHostShutdown', () => {
  it('sends nothing off Windows, to a peer below fork 72 or to a peer nobody normalised', async () => {
    const at = home();
    let opened = 0;
    const connect = () => {
      opened++;
      return fakeChannel().channel;
    };
    for (const [platform, peer] of [
      ['linux', SELF_PROTOCOL],
      ['darwin', SELF_PROTOCOL],
      ['win32', forkPeer(71)],
      ['win32', { major: 27, minor: 99, fork: 200 }],
      ['win32', null],
      // The application number alone has no fork counter, so it never reads as fork 72.
      ['win32', PROTOCOL_VERSION as unknown as typeof SELF_PROTOCOL],
    ] as const) {
      await expect(requestHostShutdown(at, { platform, peer, connect })).resolves.toBe(
        'unsupported',
      );
    }
    expect(opened).toBe(0);
  });

  async function shutdownAgainst(answer: (at: string, challenge: string) => object | null) {
    const at = home();
    if (process.platform !== 'win32') temporary.push(dirname(ipcPath(at, 'host')));
    const fake = fakeChannel();
    const pending = requestHostShutdown(at, {
      platform: 'win32',
      peer: SELF_PROTOCOL,
      connect: () => fake.channel,
      timeoutMs: 200,
    });
    await tick();
    expect(fake.frames).toHaveLength(1);
    const request = fake.request();
    expect(request).toEqual({ t: 'shutdown', challenge: request.challenge });
    const reply = answer(at, request.challenge as string);
    if (reply) fake.answer(reply);
    const result = await pending;
    expect(fake.frames).toHaveLength(1);
    return result;
  }

  it('reads a proven answer', async () => {
    await expect(
      shutdownAgainst((at, c) => ({ t: 'shutting_down', proof: ipcProof(at, 'host', c) })),
    ).resolves.toBe('stopping');
    await expect(
      shutdownAgainst((at, c) => ({
        t: 'error',
        code: 'unavailable',
        proof: ipcProof(at, 'host', c),
      })),
    ).resolves.toBe('unavailable');
    await expect(
      shutdownAgainst((at, c) => ({
        t: 'error',
        code: 'invalid_control',
        proof: ipcProof(at, 'host', c),
      })),
    ).resolves.toBe('refused');
  });

  it('calls an unproven or silent server foreign or silent', async () => {
    await expect(shutdownAgainst(() => ({ t: 'shutting_down' }))).resolves.toBe('foreign');
    await expect(
      shutdownAgainst(() => ({ t: 'shutting_down', proof: 'e'.repeat(64) })),
    ).resolves.toBe('foreign');
    await expect(shutdownAgainst(() => null)).resolves.toBe('silent');
  });
});
