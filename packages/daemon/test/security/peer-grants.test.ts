import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { HISTORY_ROUTE_FILE } from '../../src/history/route-file.js';
import { loginChangedListeners } from '../../src/peers/login-listeners.js';
import { runtimeDirectory } from '../../src/runtime/ownership/storage.js';
import { HistoryGrants } from '../../src/security/history-grants.js';
import {
  PEER_REPLY_PATTERN,
  PEER_TOKEN_PATTERN,
  type PeerGrants,
} from '../../src/security/peer-grants.js';
import { deferred, peerGrantWorld, type PeerGrantWorld } from '../helpers/peer-grant-world.js';

/**
 * The peer grant store (peer agents X10, roadmap 3.3): eligibility rules 1 to
 * 9 with one case each, rotation and revocation. Real stores, real launch
 * records and helper records in a temporary home, synthetic tokens. No
 * process, no route: a scope is shown by the route file and the store.
 */
const worlds: PeerGrantWorld[] = [];
afterEach(async () => {
  for (const world of worlds.splice(0)) await world.dispose();
});
function world(): PeerGrantWorld {
  const w = peerGrantWorld();
  worlds.push(w);
  return w;
}

const live = (grants: PeerGrants, token: string | undefined) =>
  token === undefined ? null : grants.lookup(token);

it('grants a root chat a caller grant through a private route file holding exactly five keys', async () => {
  const w = world();
  const runtime = w.launch(w.root);
  const route = await w.attach(runtime);
  expect(route).not.toBeNull();
  expect(route!.scope).toBe('caller');
  expect(route!.url).toBe('http://127.0.0.1:40500');
  expect(route!.token).toMatch(PEER_TOKEN_PATTERN);
  expect(route!.reply).toMatch(PEER_REPLY_PATTERN);
  expect(Object.keys(JSON.parse(readFileSync(w.routePath(runtime), 'utf8'))).sort()).toEqual([
    'reply',
    'scope',
    'token',
    'url',
    'version',
  ]);
  const grant = w.grants.lookup(route!.token)!;
  expect(grant).toMatchObject({ runtimeId: runtime, profileId: w.profile.id, scope: 'caller' });
  expect(grant.reply).toBe(route!.reply);
  expect(w.grants.isCurrent(grant)).toBe(true);
  // A reply key is never a credential.
  expect(w.grants.lookup(route!.reply)).toBeNull();
});

it('rule 1: grants nothing when the launch record does not match the binding', async () => {
  const w = world();
  expect(await w.attach(w.launch(w.root, { mismatch: true }))).toBeNull();
  expect(w.grants.size().grants).toBe(0);
});

it('rule 2: grants nothing with peer control off or while the profile is ending', async () => {
  const w = world();
  w.profiles.patchSettings(w.profile.id, { peerControl: false });
  expect(await w.attach(w.launch(w.root))).toBeNull();
  w.profiles.patchSettings(w.profile.id, { peerControl: true });
  const release = await w.grants.endProfile(w.profile.id);
  const other = w.chat();
  expect(await w.attach(w.launch(other))).toBeNull();
  release();
  expect((await w.attach(w.launch(other)))?.scope).toBe('caller');
});

it("rule 3: grants nothing when the chat's own switch is off, and follows the profile when null", async () => {
  const w = world();
  w.sessions.setPeerControl(w.root, false);
  const runtime = w.launch(w.root);
  expect(await w.attach(runtime)).toBeNull();
  w.sessions.setPeerControl(w.root, null);
  await w.grants.settled();
  expect(w.route(runtime)?.scope).toBe('caller');
});

it('rule 4: an account that may not call gives a root no grant and a child only `child`', async () => {
  const w = world();
  const child = w.chat(w.root);
  w.accounts.setPeerSettings(w.account!.id, { peer_access: 'start_only' });
  expect(await w.attach(w.launch(w.root))).toBeNull();
  expect((await w.attach(w.launch(child)))?.scope).toBe('child');
  w.accounts.setPeerSettings(w.account!.id, { peer_access: 'call_only' });
  await w.grants.settled();
  expect(w.grants.size().grants).toBe(2);
});

it('rule 5: grants nothing when the release did not pin the peer helper', async () => {
  const w = world();
  expect(await w.attach(w.launch(w.root, { helper: false }))).toBeNull();
  expect(await w.attach(w.launch(w.root, { helper: 'other' }))).toBeNull();
  expect((await w.attach(w.launch(w.root)))?.scope).toBe('caller');
});

it('rule 6: with no maxDepth depth never withholds caller, and with one a chat at the limit holds child', async () => {
  const w = world();
  const one = w.chat(w.root);
  const two = w.chat(one);
  const three = w.chat(two);
  const runtimes = [w.root, one, two, three].map((id) => w.launch(id));
  for (const runtime of runtimes) expect((await w.attach(runtime))?.scope).toBe('caller');
  w.profiles.patchSettings(w.profile.id, { peerLimits: { maxDepth: 2 } });
  await w.grants.settled();
  expect(runtimes.map((id) => w.route(id)?.scope)).toEqual(['caller', 'caller', 'child', 'child']);
});

it('rule 7: a chat the owner took over gets no grant of its own', async () => {
  const w = world();
  const child = w.chat(w.root);
  w.db
    .prepare('UPDATE peer_links SET owner_took_over_at = ? WHERE session_id = ?')
    .run(new Date().toISOString(), child);
  expect(await w.attach(w.launch(child))).toBeNull();
});

it.each(['programme', 'huddle_spawn', 'huddle_lifecycle'] as const)(
  'rule 8: a %s launch gets nothing',
  async (kind) => {
    const w = world();
    const runtime = w.launch(w.root);
    w.kinds.set(runtime, kind);
    expect(await w.attach(runtime)).toBeNull();
  },
);

it('rule 8: the peer kind is not excluded, and a peer child still gets no history grant', async () => {
  const w = world();
  const child = w.chat(w.root);
  const grandchild = w.chat(child);
  const history = new HistoryGrants({
    home: w.home,
    runtimes: w.runtimes,
    declaresHistorySkill: () => true,
    enabled: () => true,
    log: () => {},
  });
  try {
    history.listening(40_501);
    const childRuntime = w.launch(child);
    const grandRuntime = w.launch(grandchild);
    expect(w.runtimes.automatedLaunch(childRuntime, child)).toBe('peer');
    expect((await w.attach(childRuntime))?.scope).toBe('caller');
    w.profiles.patchSettings(w.profile.id, { peerLimits: { maxDepth: 1 } });
    expect((await w.attach(grandRuntime))?.scope).toBe('child');
    for (const id of [childRuntime, grandRuntime]) history.attached(id);
    await history.settled();
    for (const id of [childRuntime, grandRuntime])
      expect(existsSync(join(runtimeDirectory(w.home, id), HISTORY_ROUTE_FILE))).toBe(false);
    expect(history.size().grants).toBe(0);
  } finally {
    await history.close();
  }
});

it('rule 9: a remote launch or resume gets no caller grant, an automatic resume keeps that, and a local resume restores it', async () => {
  const w = world();
  const child = w.chat(w.root);
  expect(await w.attach(w.launch(w.root, { origin: 'remote' }))).toBeNull();
  expect((await w.attach(w.launch(child, { origin: 'remote' })))?.scope).toBe('child');
  // Boot auto-resume, a migration or a restart names no origin: it inherits the placement's.
  const inherited = w.launch(w.root);
  expect(w.runtimes.remoteLaunch(inherited)).toBe(true);
  expect(await w.attach(inherited)).toBeNull();
  const local = w.launch(w.root, { origin: 'local' });
  expect(w.runtimes.remoteLaunch(local)).toBe(false);
  expect((await w.attach(local))?.scope).toBe('caller');
  expect((await w.attach(w.launch(child, { origin: 'local' })))?.scope).toBe('caller');
  // Inherited from a local launch: still local.
  expect((await w.attach(w.launch(w.root)))?.scope).toBe('caller');
});

it('rotation revokes the old token synchronously, before the new file is written', async () => {
  const w = world();
  const runtime = w.launch(w.root);
  const first = (await w.attach(runtime))!;
  const hold = { reached: deferred(), go: deferred() };
  w.state.renameHold = hold;
  w.grants.attached(runtime);
  expect(w.grants.lookup(first.token)).toBeNull();
  await hold.reached.promise;
  // The new file is not in place yet: the file on disk still names the dead token.
  expect(w.route(runtime)!.token).toBe(first.token);
  expect(w.grants.lookup(first.token)).toBeNull();
  w.state.renameHold = null;
  hold.go.resolve();
  await w.grants.settled();
  const second = w.route(runtime)!;
  expect(second.token).not.toBe(first.token);
  expect(second.reply).not.toBe(first.reply);
  expect(live(w.grants, second.token)?.runtimeId).toBe(runtime);
});

it('a maintenance pause lets a started write finish and holds a queued one until release', async () => {
  const w = world();
  const first = w.launch(w.root);
  const second = w.launch(w.chat());
  const hold = { reached: deferred(), go: deferred() };
  w.state.renameHold = hold;
  w.grants.attached(first);
  await hold.reached.promise;
  const pause = w.grants.pause();
  w.grants.attached(second);
  let drained = false;
  const drain = pause.drain(5_000).then(() => (drained = true));
  for (let turn = 0; turn < 5; turn++) await new Promise((done) => setImmediate(done));
  expect(drained).toBe(false);
  w.state.renameHold = null;
  hold.go.resolve();
  await drain;
  expect(w.route(first)).not.toBeNull();
  // The queued check has not run: no file, and no token yet.
  expect(w.route(second)).toBeNull();
  expect(w.grants.size().pending).toBe(0);
  pause.release();
  await w.grants.settled();
  expect(live(w.grants, w.route(second)?.token)?.runtimeId).toBe(second);
});

it('retirement revokes at once and removes the file', async () => {
  const w = world();
  const runtime = w.launch(w.root);
  const route = (await w.attach(runtime))!;
  w.grants.retired(runtime);
  expect(w.grants.lookup(route.token)).toBeNull();
  await w.grants.settled();
  expect(w.route(runtime)).toBeNull();
});

/** Each trigger runs synchronously and the token is dead before anything awaits. */
it.each([
  [
    'the profile switch off',
    (w: PeerGrantWorld) => w.profiles.patchSettings(w.profile.id, { peerControl: false }),
  ],
  ["the chat's switch off", (w: PeerGrantWorld) => w.sessions.setPeerControl(w.root, false)],
  [
    'peer access lowered',
    (w: PeerGrantWorld) => w.accounts.setPeerSettings(w.account!.id, { peer_access: 'off' }),
  ],
  ['the account logged out', (w: PeerGrantWorld) => w.accounts.setLoggedIn(w.account!.id, false)],
  [
    'maxDepth set',
    (w: PeerGrantWorld) => w.profiles.patchSettings(w.profile.id, { peerLimits: { maxDepth: 5 } }),
  ],
] as const)('%s revokes synchronously before any await', async (_name, trigger) => {
  const w = world();
  const runtime = w.launch(w.root);
  const route = (await w.attach(runtime))!;
  trigger(w);
  expect(w.grants.lookup(route.token)).toBeNull();
  await w.grants.settled();
  const after = w.route(runtime);
  if (after) expect(after.token).not.toBe(route.token);
});

it('a logout revokes at once even when another login listener throws', async () => {
  const w = world();
  const runtime = w.launch(w.root);
  const route = (await w.attach(runtime))!;
  const told: number[] = [];
  // The daemon's composition: the login answers and the gateway beside the peer store.
  w.accounts.onLoggedInChanged = loginChangedListeners(
    (accountId) => w.grants.accountChanged(accountId),
    () => {
      throw new Error('a socket send failed');
    },
    (account) => told.push(account.id),
  );
  w.accounts.setLoggedIn(w.account!.id, false);
  expect(w.grants.lookup(route.token)).toBeNull();
  // A listener after the one that threw still hears the change.
  expect(told).toEqual([w.account!.id]);
  await w.grants.settled();
});

it('the owner taking over a child revokes its own grant at once and grants nothing after', async () => {
  const w = world();
  const child = w.chat(w.root);
  const runtime = w.launch(child);
  const route = (await w.attach(runtime))!;
  w.db
    .prepare('UPDATE peer_links SET owner_took_over_at = ? WHERE session_id = ?')
    .run(new Date().toISOString(), child);
  w.grants.chatChanged(child);
  expect(w.grants.lookup(route.token)).toBeNull();
  await w.grants.settled();
  expect(w.route(runtime)).toBeNull();
});

it('profile end and close revoke synchronously, before their first await', async () => {
  const w = world();
  const route = (await w.attach(w.launch(w.root)))!;
  const ending = w.grants.endProfile(w.profile.id);
  expect(w.grants.lookup(route.token)).toBeNull();
  (await ending)();
  const again = (await w.attach(w.launch(w.root)))!;
  const closing = w.grants.close();
  expect(w.grants.lookup(again.token)).toBeNull();
  await closing;
  // Close leaves the file for the next daemon, which rotates it on attach.
  expect(w.route(w.runtimes.ownerOf(w.root)!.runtime_id)?.token).toBe(again.token);
});

it('lowering maxDepth rotates every grant of the profile, so a chat now at the limit holds child', async () => {
  const w = world();
  const one = w.chat(w.root);
  const two = w.chat(one);
  w.profiles.patchSettings(w.profile.id, { peerLimits: { maxDepth: 3 } });
  const runtimes = [w.root, one, two].map((id) => w.launch(id));
  const before = [];
  for (const runtime of runtimes) before.push((await w.attach(runtime))!);
  expect(before.map((route) => route.scope)).toEqual(['caller', 'caller', 'caller']);
  w.profiles.patchSettings(w.profile.id, { peerLimits: { maxDepth: 1 } });
  for (const route of before) expect(w.grants.lookup(route.token)).toBeNull();
  await w.grants.settled();
  const after = runtimes.map((id) => w.route(id)!);
  expect(after.map((route) => route.scope)).toEqual(['caller', 'child', 'child']);
  expect(after.map((route) => w.grants.lookup(route.token)?.scope)).toEqual([
    'caller',
    'child',
    'child',
  ]);
  // Clearing the limit rotates again and gives caller back.
  w.profiles.patchSettings(w.profile.id, { peerLimits: { maxDepth: null } });
  await w.grants.settled();
  expect(runtimes.map((id) => w.route(id)!.scope)).toEqual(['caller', 'caller', 'caller']);
});

it('a change of another profile setting rotates nothing', async () => {
  const w = world();
  const route = (await w.attach(w.launch(w.root)))!;
  w.profiles.patchSettings(w.profile.id, { peerLimits: { maxChildren: 4 }, historySkill: false });
  expect(w.grants.lookup(route.token)?.runtimeId).toBeDefined();
});

it('has no fixed holder count: a 257th live runtime gets its grant', async () => {
  const w = world();
  const runtimes = Array.from({ length: 257 }, () => w.launch(w.chat()));
  for (const runtime of runtimes) w.grants.attached(runtime);
  await w.grants.settled();
  expect(w.grants.size().grants).toBe(257);
  const last = w.route(runtimes.at(-1)!)!;
  expect(w.grants.lookup(last.token)?.runtimeId).toBe(runtimes.at(-1));
});

it('looks up only well-formed tokens and never another audience', async () => {
  const w = world();
  const route = (await w.attach(w.launch(w.root)))!;
  expect(w.grants.lookup(route.token.replace('pp_', 'ph_'))).toBeNull();
  expect(w.grants.lookup(`${route.token}0`)).toBeNull();
  expect(w.grants.lookup(randomUUID())).toBeNull();
  expect(w.grants.lookup(42 as unknown as string)).toBeNull();
});
