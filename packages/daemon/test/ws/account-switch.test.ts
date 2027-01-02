import { randomUUID } from 'node:crypto';
import { EventEmitter } from 'node:events';
import type { WSContext } from 'hono/ws';
import { afterEach, expect, it, vi } from 'vitest';
import { secret } from '@puddle/shared/node';
import { openDatabase } from '../../src/db/db.js';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { ProfileStore } from '../../src/db/stores/profiles.js';
import { ProjectStore } from '../../src/db/stores/projects.js';
import { RepoStore } from '../../src/db/stores/repos.js';
import { SessionStore } from '../../src/db/stores/sessions.js';
import { LeaseRegistry } from '../../src/security/leases.js';
import { ProfileAccess } from '../../src/security/profile-access.js';
import { WsGateway, type WsGatewayDeps } from '../../src/ws/gateway.js';

/**
 * An account switch in progress (fork 77) travels on the status messages every
 * status subscriber already receives: the switch's own start and end, and any
 * status published meanwhile. A remote lease receives it for its own
 * profile's sessions only, through the existing profile filter.
 */
const cleanup: Array<() => void> = [];
afterEach(() => {
  cleanup
    .splice(0)
    .reverse()
    .forEach((close) => close());
});

function fixture() {
  const db = openDatabase(':memory:');
  cleanup.push(() => db.close());
  const stores = {
    profiles: new ProfileStore(db),
    projects: new ProjectStore(db),
    sessions: new SessionStore(db),
    accounts: new AccountStore(db),
    repos: new RepoStore(db),
  };
  const sessions = ['one', 'two'].map((name) => {
    const profile = stores.profiles.create({ name, branch_prefix: '' });
    const repo = stores.repos.create({
      path: `/tmp/switch-${name}`,
      default_base_branch: 'main',
      onboarding_notes: null,
      fetch_enabled: false,
    });
    const project = stores.projects.create({ name, profile_id: profile.id, repo_id: repo.id });
    const account = stores.accounts.create({
      profile_id: profile.id,
      agent_type: 'fake',
      label: 'main',
      config_dir: `/tmp/switch-config-${name}`,
      skip_permissions_default: false,
    });
    const session = stores.sessions.create({
      id: randomUUID(),
      project_id: project.id,
      account_id: account.id,
      worktree_path: repo.path,
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent',
      agent_type: 'fake',
      title: name,
      skip_permissions: false,
    });
    return { profile, session };
  });
  const authority = new LeaseRegistry();
  cleanup.push(() => authority.dispose());
  const switching = new Map<string, string>();
  const service = Object.assign(new EventEmitter(), {
    get: (id: string) => stores.sessions.get(id),
    assertLegacyRuntime: vi.fn(),
    accountSwitching: (id: string) => switching.get(id),
  });
  const gateway = new WsGateway({
    authority,
    profileAccess: new ProfileAccess(stores),
    ptys: Object.assign(new EventEmitter(), { write: vi.fn() }),
    service,
    theme: { set: vi.fn() },
    transcripts: { acquire: vi.fn(() => () => undefined), wake: vi.fn() },
  } as unknown as WsGatewayDeps);
  const subscriber = (token: string) => {
    const send = vi.fn();
    const ws = { readyState: 1, send, close: vi.fn() } as unknown as WSContext;
    const connection = gateway.connection();
    const receive = (message: object) =>
      connection.onMessage({ data: JSON.stringify(message) }, ws);
    receive({ t: 'auth', token, resource: secret() });
    receive({ t: 'subscribe-status' });
    send.mockClear();
    cleanup.push(() => connection.onClose({}, ws));
    return () => send.mock.calls.map(([data]) => JSON.parse(data as string) as unknown);
  };
  const [one, two] = sessions as [(typeof sessions)[0], (typeof sessions)[0]];
  return { one, two, authority, service, switching, subscriber };
}

it('sends the switch start, the statuses meanwhile and its end as status messages', () => {
  const f = fixture();
  const local = f.subscriber(f.authority.create().token);
  const session = f.one.session.id;
  const base = { t: 'status', session, last_activity_at: null };
  f.switching.set(session, 'waiting_input');
  f.service.emit('account-switch', {
    session,
    status: 'waiting_input',
    last_activity_at: null,
    account_switching: 'waiting_input',
  });
  f.service.emit('status', { session, status: 'exited', last_activity_at: null });
  f.switching.delete(session);
  f.service.emit('account-switch', { session, status: 'running', last_activity_at: null });
  f.service.emit('status', { session, status: 'waiting_input', last_activity_at: null });
  expect(local()).toEqual([
    { ...base, status: 'waiting_input', account_switching: 'waiting_input' },
    { ...base, status: 'exited', account_switching: 'waiting_input' },
    { ...base, status: 'running' },
    { ...base, status: 'waiting_input' },
  ]);
});

it('reaches a remote lease for its own profile’s sessions only', () => {
  const f = fixture();
  const remote = f.subscriber(f.authority.create(f.one.profile.id).token);
  for (const { session } of [f.one, f.two]) {
    f.switching.set(session.id, 'running');
    f.service.emit('status', { session: session.id, status: 'exited', last_activity_at: null });
  }
  expect(remote()).toEqual([
    {
      t: 'status',
      session: f.one.session.id,
      status: 'exited',
      last_activity_at: null,
      account_switching: 'running',
    },
  ]);
});

it('carries why automatic continue did not move a session on its notice, to its own profile', () => {
  const f = fixture();
  const remote = f.subscriber(f.authority.create(f.one.profile.id).token);
  const reason = 'No other account is signed in with capacity left.';
  for (const { session } of [f.one, f.two])
    f.service.emit('notice', {
      level: 'warning',
      title: 'Auto-continue did not switch',
      detail: `${reason} Choose Continue on… to move it yourself.`,
      session: session.id,
      auto_continue_reason: reason,
    });
  expect(remote()).toEqual([
    {
      t: 'notice',
      level: 'warning',
      title: 'Auto-continue did not switch',
      detail: `${reason} Choose Continue on… to move it yourself.`,
      session: f.one.session.id,
      auto_continue_reason: reason,
    },
  ]);
});
