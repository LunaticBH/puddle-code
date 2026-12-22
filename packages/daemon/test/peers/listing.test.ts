import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { PEER_NO_NOTE, peerListResponseSchema, type Session } from '@puddle/shared';
import { AccountStore } from '../../src/db/stores/accounts.js';
import { listPeers, type PeerListAdapter } from '../../src/peers/listing.js';
import { runtimeDatabase } from '../helpers/runtime-database.js';

/**
 * The peer list (peer agents X11, roadmap 3.9): only the caller's profile's
 * accounts, each with whether it is logged in, startable and askable, its
 * catalogue, its note or the no-note sentence, and its limit state, read from
 * what Puddle already holds. Nothing here starts a usage probe.
 */

type Fixture = ReturnType<typeof runtimeDatabase>;
let fixture: Fixture | null = null;
afterEach(() => {
  fixture?.db.close();
  fixture = null;
});

const NOW = Date.parse('2026-12-21T12:00:00.000Z');

interface Reads {
  usage: Array<{ id: number; refresh: boolean }>;
  statuses: string[][];
}

function world(options: { windows?: Record<string, number[] | undefined> } = {}) {
  const f = runtimeDatabase('interactive');
  fixture = f;
  const accounts = new AccountStore(f.db);
  const make = (profile: string, agent: string, label: string) =>
    accounts.create({
      profile_id: profile,
      agent_type: agent,
      label,
      config_dir: join(f.home, 'accounts', label),
      skip_permissions_default: false,
    });
  const work = make(f.profile.id, 'alpha', 'work');
  const spare = make(f.profile.id, 'alpha', 'spare');
  const plain = make(f.profile.id, 'beta', 'plain');
  const other = f.profiles.create({ name: 'other', branch_prefix: '' });
  const foreign = make(other.id, 'alpha', 'foreign');
  accounts.setLoggedIn(work.id, true);
  accounts.setLoggedIn(plain.id, true);
  accounts.setLoggedIn(foreign.id, true);
  accounts.setPeerSettings(work.id, { peer_note: 'Good at long refactors.' });
  const reads: Reads = { usage: [], statuses: [] };
  const alpha: PeerListAdapter = {
    id: 'alpha',
    displayName: 'Alpha',
    scriptedTurns: true,
    prepareHeadlessLaunch: () => Promise.reject(new Error('not in this test')),
    launchOptions: {
      models: [{ value: 'large', label: 'Large' }],
      efforts: ['low', 'high'],
    },
    readSubscriptionUsage: (account, { refresh }) => {
      reads.usage.push({ id: account.id, refresh });
      const percentages = options.windows?.[account.label];
      return {
        reading: {
          value: percentages?.map((used_percentage, index) => ({
            key: `w${index}`,
            label: `Window ${index}`,
            used_percentage,
            resets: null,
          })),
          capturedAt: percentages ? NOW - 60_000 : null,
          checkedAt: null,
          failed: false,
          fresh: true,
          running: false,
        },
        settled: null,
      };
    },
  };
  const beta: PeerListAdapter = { id: 'beta', displayName: 'Beta' };
  const adapters = new Map([
    ['alpha', alpha],
    ['beta', beta],
  ]);
  let live: Session[] = [];
  const deps = {
    accounts,
    sessions: {
      listByStatus: (statuses: Session['status'][]) => {
        reads.statuses.push([...statuses]);
        return live;
      },
    },
    adapters: {
      has: (id: string) => adapters.has(id),
      get: (id: string) => adapters.get(id)!,
    },
    now: () => NOW,
  };
  return {
    f,
    accounts,
    work,
    spare,
    plain,
    foreign,
    reads,
    deps,
    setLive: (sessions: Session[]) => (live = sessions),
    list: (query: { provider?: string; all?: '1' } = {}, caller: number | null = work.id) =>
      peerListResponseSchema.parse(
        listPeers(deps, { profileId: f.profile.id, callerAccountId: caller, query }),
      ),
  };
}

describe('the peer list', () => {
  it("shows only the caller's profile's accounts, and hides unstartable ones by default", () => {
    const w = world();
    const all = w.list({ all: '1' });
    const ids = all.accounts.map((a) => a.id);
    expect(ids).toContain(w.work.id);
    expect(ids).toContain(w.spare.id);
    expect(ids).toContain(w.plain.id);
    expect(ids).toContain(w.f.account!.id);
    expect(ids).not.toContain(w.foreign.id);
    expect(all.hidden).toBe(0);

    const startable = w.list();
    expect(startable.accounts.map((a) => a.id).sort()).toEqual([w.work.id, w.plain.id].sort());
    // `spare` is logged out and the fixture's account has no adapter here.
    expect(startable.hidden).toBe(2);
    const reasons = Object.fromEntries(all.accounts.map((a) => [a.id, a.reason]));
    expect(reasons[w.spare.id]).toBe('account_logged_out');
    expect(reasons[w.f.account!.id]).toBe('agent_unavailable');
    expect(reasons[w.work.id]).toBeNull();
  });

  it('filters by provider and marks the caller own account', () => {
    const w = world();
    const alpha = w.list({ provider: 'alpha', all: '1' });
    expect(alpha.accounts.map((a) => a.id).sort()).toEqual([w.work.id, w.spare.id].sort());
    expect(alpha.accounts.find((a) => a.id === w.work.id)!.same_account_as_you).toBe(true);
    expect(alpha.accounts.find((a) => a.id === w.spare.id)!.same_account_as_you).toBe(false);
    expect(w.list({ provider: 'gamma', all: '1' }).accounts).toEqual([]);
  });

  it('shows logged_in, askable, modes, catalogues and the note or the no-note sentence', () => {
    const w = world();
    const all = w.list({ all: '1' });
    const work = all.accounts.find((a) => a.id === w.work.id)!;
    expect(work).toMatchObject({
      account: 'work',
      provider: 'alpha',
      provider_name: 'Alpha',
      logged_in: true,
      startable: true,
      askable: true,
      modes: ['interactive', 'headless'],
      models: [{ value: 'large', label: 'Large' }],
      efforts: ['low', 'high'],
      note: 'Good at long refactors.',
      note_set: true,
    });
    const plain = all.accounts.find((a) => a.id === w.plain.id)!;
    expect(plain).toMatchObject({
      provider_name: 'Beta',
      askable: false,
      modes: ['interactive'],
      // No catalogue: any model name goes, said as such and never as null.
      models: 'any',
      efforts: [],
      note: PEER_NO_NOTE,
      note_set: false,
    });
    expect(all.accounts.find((a) => a.id === w.spare.id)!.logged_in).toBe(false);
  });

  it('refuses starting an account whose access is off and keeps askable to start access', () => {
    const w = world();
    w.accounts.setPeerSettings(w.work.id, { peer_access: 'call_only' });
    const work = w.list({ all: '1' }).accounts.find((a) => a.id === w.work.id)!;
    expect(work).toMatchObject({ startable: false, reason: 'account_peer_off', askable: false });
    w.accounts.setPeerSettings(w.work.id, { peer_access: 'start_only' });
    const again = w.list({ all: '1' }).accounts.find((a) => a.id === w.work.id)!;
    expect(again).toMatchObject({ startable: true, reason: null, askable: true });
  });

  it('reads the limit state from cached usage only, never starting a probe', () => {
    const w = world({ windows: { spare: [40, 12] } });
    const all = w.list({ all: '1' }).accounts;
    const work = all.find((a) => a.id === w.work.id)!;
    expect(work.limit).toEqual({
      state: 'unknown',
      source: null,
      used_percentage: null,
      read_at: null,
    });
    const spare = all.find((a) => a.id === w.spare.id)!;
    expect(spare.limit).toEqual({
      state: 'clear',
      source: 'usage',
      used_percentage: 40,
      read_at: new Date(NOW - 60_000).toISOString(),
    });
    expect(w.reads.usage.length).toBeGreaterThan(0);
    expect(w.reads.usage.every((read) => read.refresh === false)).toBe(true);
  });

  it('marks an account limited from its cached usage or from a live chat that shows its limit', () => {
    const w = world({ windows: { work: [97] } });
    const work = w.list({ all: '1' }).accounts.find((a) => a.id === w.work.id)!;
    expect(work.limit).toMatchObject({ state: 'limited', source: 'usage', used_percentage: 97 });
    expect(work).toMatchObject({ startable: false, reason: 'account_limited' });
    expect(w.list().accounts.map((a) => a.id)).not.toContain(w.work.id);

    w.setLive([
      {
        ...w.f.session,
        account_id: w.plain.id,
        status: 'running',
        limit_reached_at: new Date(NOW - 5_000).toISOString(),
      } as Session,
    ]);
    const plain = w.list({ all: '1' }).accounts.find((a) => a.id === w.plain.id)!;
    expect(plain.limit).toEqual({
      state: 'limited',
      source: 'chat',
      used_percentage: null,
      read_at: null,
    });
    expect(plain.reason).toBe('account_limited');
    expect(w.reads.statuses.at(-1)).toEqual(['starting', 'running', 'waiting_input']);
  });
});
