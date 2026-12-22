import { readFileSync } from 'node:fs';
import { afterEach, expect, it, vi } from 'vitest';
import { peerGrantWorld, type PeerGrantWorld } from '../helpers/peer-grant-world.js';

/**
 * No secret leaves the grant store (peer agents X10, roadmap section 6): log
 * lines, console output, session events and every other database row are
 * captured through a mint, a rotation, a refused request and a failed write,
 * and none holds a token, a reply key or route file content.
 */
const worlds: PeerGrantWorld[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const world of worlds.splice(0)) await world.dispose();
});

/** Every row of every table, as text. */
function databaseText(world: PeerGrantWorld): string {
  const tables = world.db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
    .all() as Array<{ name: string }>;
  return tables
    .map(({ name }) => JSON.stringify(world.db.prepare(`SELECT * FROM "${name}"`).all()))
    .join('\n');
}

it('logs no token, reply key or route file content through a mint, a rotation, a refusal and a failed write', async () => {
  const console_: string[] = [];
  for (const method of ['log', 'info', 'warn', 'error', 'debug'] as const)
    vi.spyOn(console, method).mockImplementation((...args: unknown[]) => {
      console_.push(args.map(String).join(' '));
    });
  const w = peerGrantWorld();
  worlds.push(w);
  const routes: string[] = [];
  const keep = (runtimeId: string) => {
    routes.push(readFileSync(w.routePath(runtimeId), 'utf8'));
  };

  // A mint.
  const root = w.launch(w.root);
  expect(await w.attach(root)).not.toBeNull();
  keep(root);
  // A rotation, through the chat's own switch, and back.
  w.sessions.setPeerControl(w.root, false);
  await w.grants.settled();
  w.sessions.setPeerControl(w.root, null);
  await w.grants.settled();
  keep(root);
  // Refused requests: a well-formed dead token, a malformed one, another audience.
  const dead = JSON.parse(routes[0]!) as { token: string; reply: string };
  expect(w.grants.lookup(dead.token)).toBeNull();
  expect(w.grants.lookup(dead.reply)).toBeNull();
  expect(w.grants.lookup(`${dead.token}0`)).toBeNull();
  // A refused mint: the release did not pin the peer helper.
  expect(await w.attach(w.launch(w.chat(), { helper: false }))).toBeNull();
  // A failed write: the store says so, by runtime id only.
  w.state.renameFails = true;
  const failed = w.launch(w.chat());
  expect(await w.attach(failed)).toBeNull();
  w.state.renameFails = false;
  // A retirement removes the file.
  w.grants.retired(root);
  await w.grants.settled();

  expect(w.secrets.length).toBeGreaterThanOrEqual(6);
  expect(w.logs.some((line) => line.includes(failed))).toBe(true);
  const captured = [...w.logs, ...console_, databaseText(w)].join('\n');
  for (const secret of w.secrets) {
    expect(captured).not.toContain(secret);
    // Nor the part after the prefix, in case a line strips it.
    expect(captured).not.toContain(secret.slice(secret.indexOf('_') + 1));
  }
  for (const route of routes) expect(captured).not.toContain(route);
  expect(captured).not.toMatch(/"scope"\s*:/);
  expect(captured).not.toMatch(/\bppr?_[a-f0-9]{16}/);
});
