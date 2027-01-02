import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import {
  HISTORY_CONTINUE_FEATURE,
  SELF_PROTOCOL,
  type Account,
  type AgentType,
  type PeerProtocol,
} from '@puddle/shared';
import { forkPeer, peerFixture, seedVersion } from '../../../../shared/test/helpers/version';

// A remote transport for the hook's case below, switched per call.
const transport = vi.hoisted(() => ({ remote: false }));
vi.mock('../../../src/lib/transport/browser-transport', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  browserTransport: () => (transport.remote ? {} : null),
}));

const { continueAccounts, continueOffered, matchImportAccount } =
  await import('../../../src/features/past-chats/continue/availability');
const { usePastChatsOffered } =
  await import('../../../src/features/past-chats/archive/use-availability');

const at = forkPeer(HISTORY_CONTINUE_FEATURE.fork);
const below = forkPeer(HISTORY_CONTINUE_FEATURE.fork - 1);
const above = forkPeer(HISTORY_CONTINUE_FEATURE.fork + 1);
const nextMajor = { ...at, major: SELF_PROTOCOL.major + 1, minor: 0 };

const account = (id: number, label: string, agent_type = 'claude-code'): Account => ({
  id,
  profile_id: 'p1',
  agent_type,
  label,
  config_dir: `/accounts/${label}`,
  skip_permissions_default: false,
  logged_in: true,
  created_at: '2026-12-01T00:00:00.000Z',
});

const agent = (id: string, marked: boolean): AgentType => ({
  id,
  display_name: id,
  capabilities: { resume: true, skip_permissions: false },
  ...(marked ? { history_continue: true as const } : {}),
});

const agents = [agent('claude-code', true), agent('codex', false)];
const accounts = [account(1, 'work'), account(2, 'personal'), account(3, 'other', 'codex')];

describe('continueOffered', () => {
  it('is false without a version, below the feature, on another major and remotely', () => {
    expect(continueOffered(null, false)).toBe(false);
    expect(continueOffered(undefined, false)).toBe(false);
    expect(continueOffered(below, false)).toBe(false);
    expect(continueOffered(nextMajor, false)).toBe(false);
    expect(continueOffered(at, true)).toBe(false);
  });

  it('is true at the feature on a local or SSH transport', () => {
    expect(continueOffered(at, false)).toBe(true);
    expect(continueOffered(above, false)).toBe(true);
  });
});

describe('continueAccounts', () => {
  it('keeps only the accounts of agents marked history_continue', () => {
    expect(continueAccounts(accounts, agents).map((entry) => entry.id)).toEqual([1, 2]);
  });

  it('keeps none when no agent is marked or nothing is read', () => {
    expect(continueAccounts(accounts, [agent('claude-code', false)])).toEqual([]);
    expect(continueAccounts([], agents)).toEqual([]);
  });
});

describe('matchImportAccount (contract C13)', () => {
  const choices = continueAccounts(accounts, agents);

  it('matches the account by id and label', () => {
    expect(matchImportAccount({ account: 'personal', account_id: 2 }, choices)?.id).toBe(2);
  });

  it('refuses an id reused under another label', () => {
    expect(matchImportAccount({ account: 'work', account_id: 2 }, choices)).toBeNull();
  });

  it('refuses an account of an unmarked agent', () => {
    expect(matchImportAccount({ account: 'other', account_id: 3 }, choices)).toBeNull();
  });

  it('gives null for a null or absent id', () => {
    expect(matchImportAccount({ account: 'work', account_id: null }, choices)).toBeNull();
    expect(matchImportAccount({ account: 'work' }, choices)).toBeNull();
    expect(matchImportAccount({ account: null, account_id: 1 }, choices)).toBeNull();
  });
});

describe('usePastChatsOffered().continue (read by M17b)', () => {
  /** The hook's `continue` field for a host at `protocol`, rendered once with no effects. */
  function offeredAt(protocol: PeerProtocol | null, remote = false): boolean {
    transport.remote = remote;
    const client = new QueryClient();
    if (protocol) seedVersion(client, peerFixture(protocol));
    let seen: boolean | undefined;
    const Probe = () => {
      seen = usePastChatsOffered().continue;
      return null;
    };
    renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(Probe)));
    transport.remote = false;
    client.clear();
    return seen!;
  }

  it('follows continueOffered for every host and transport', () => {
    const cases: Array<[PeerProtocol | null, boolean]> = [
      [null, false],
      [below, false],
      [at, false],
      [at, true],
      [above, false],
    ];
    for (const [protocol, remote] of cases) {
      expect(offeredAt(protocol, remote)).toBe(continueOffered(protocol, remote));
    }
    expect(offeredAt(at)).toBe(true);
    expect(offeredAt(at, true)).toBe(false);
  });
});
