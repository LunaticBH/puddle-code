import { describe, expect, it } from 'vitest';
import {
  PEER_HELPER_VERSION,
  PEER_LIMIT_KEYS,
  PEER_NO_NOTE,
  PEER_ROUTE_ERRORS,
  PEER_ROUTE_ERROR_CODES,
  PEER_ROUTES_FEATURE,
  PEER_SERVED_HELPERS,
  PROTOCOL_VERSION,
  peerChatsResponseSchema,
  peerGuideResponseSchema,
  peerListQuerySchema,
  peerListResponseSchema,
  peerProbeResponseSchema,
  peerRouteErrorSchema,
  peerWhoamiResponseSchema,
  supportsApplicationFeature,
} from '../src/index.js';

/**
 * The read shapes of the agent peer routes (application 28.106, peer agents
 * X11): the probe, whoami, guide, peers and chats, the error codes and the
 * helper numbers served. Every reply is strict, so a field the routes do not
 * name cannot reach a model.
 */
const chat = '00000000-0000-4000-8000-000000000001';
const limits = Object.fromEntries(PEER_LIMIT_KEYS.map((key) => [key, { limit: null }]));

describe('agent peer read shapes (28.106)', () => {
  it('is a feature this build serves, and serves the helper it pins', () => {
    expect(PEER_ROUTES_FEATURE).toEqual({ major: 28, minor: 106 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, PEER_ROUTES_FEATURE)).toBe(true);
    expect(PEER_SERVED_HELPERS).toContain(PEER_HELPER_VERSION);
    expect(Object.isFrozen(PEER_SERVED_HELPERS)).toBe(true);
  });

  it('gives each error code one status and one line of copy, with no em dash', () => {
    expect(Object.keys(PEER_ROUTE_ERRORS).sort()).toEqual([...PEER_ROUTE_ERROR_CODES].sort());
    expect(PEER_ROUTE_ERRORS.not_set_up.status).toBe(401);
    expect(PEER_ROUTE_ERRORS.helper_outdated.status).toBe(409);
    expect(PEER_ROUTE_ERRORS.grant_changed.status).toBe(409);
    expect(PEER_ROUTE_ERRORS.rate_limited.status).toBe(429);
    expect(PEER_ROUTE_ERRORS.not_found.status).toBe(404);
    expect(PEER_ROUTE_ERRORS.unknown_chat.status).toBe(404);
    for (const { message } of Object.values(PEER_ROUTE_ERRORS)) {
      expect(message).not.toMatch(/[\u2014\n]/);
      expect(message.length).toBeLessThanOrEqual(200);
    }
    const body = { error: { code: 'grant_changed', message: 'x' }, request_id: 'r1' };
    expect(peerRouteErrorSchema.parse(body)).toEqual(body);
    expect(() => peerRouteErrorSchema.parse({ ...body, chat_id: chat })).toThrow();
  });

  it('reads the probe and the guide strictly', () => {
    expect(peerProbeResponseSchema.parse({ helpers: [1] })).toEqual({ helpers: [1] });
    expect(() => peerProbeResponseSchema.parse({ helpers: [] })).toThrow();
    expect(() => peerProbeResponseSchema.parse({ helpers: [1], token: 'x' })).toThrow();
    expect(peerGuideResponseSchema.parse({ guide: 'text' })).toEqual({ guide: 'text' });
  });

  it('reads whoami with every limit named, unset as null and left only where counted', () => {
    const whoami = {
      chat_id: chat,
      title: 'Plan',
      account: 'work',
      account_id: 3,
      provider: 'claude-code',
      model: null,
      effort: 'high',
      depth: 0,
      scope: 'caller',
      limits,
      open_asks: 0,
    };
    expect(peerWhoamiResponseSchema.parse(whoami)).toEqual(whoami);
    const { maxDepth: _dropped, ...missing } = limits;
    expect(() => peerWhoamiResponseSchema.parse({ ...whoami, limits: missing })).toThrow();
    expect(() =>
      peerWhoamiResponseSchema.parse({
        ...whoami,
        limits: { ...limits, maxDepth: { limit: 0 } },
      }),
    ).toThrow();
    const counted = { ...limits, maxDepth: { limit: 4, left: 3 }, maxAsksPerDay: { limit: 10 } };
    expect(peerWhoamiResponseSchema.parse({ ...whoami, limits: counted }).limits).toEqual(counted);
    // A null `left` would print as "none" to the model, so it cannot be sent.
    expect(() =>
      peerWhoamiResponseSchema.parse({
        ...whoami,
        limits: { ...limits, maxDepth: { limit: 4, left: null } },
      }),
    ).toThrow();
    expect(() => peerWhoamiResponseSchema.parse({ ...whoami, scope: 'owner' })).toThrow();
  });

  it('reads the peer list query strictly and the list with the no-note sentence', () => {
    expect(peerListQuerySchema.parse({ provider: 'codex', all: '1' })).toEqual({
      provider: 'codex',
      all: '1',
    });
    expect(() => peerListQuerySchema.parse({ all: 'yes' })).toThrow();
    expect(() => peerListQuerySchema.parse({ provider: 'Codex' })).toThrow();
    expect(() => peerListQuerySchema.parse({ profile: 'a1b2c3d4e5' })).toThrow();
    const account = {
      id: 2,
      account: 'chatgpt',
      provider: 'codex',
      provider_name: 'Codex',
      logged_in: true,
      startable: true,
      reason: null,
      askable: true,
      modes: ['interactive', 'headless'],
      models: 'any',
      efforts: [],
      limit: { state: 'unknown', source: null, used_percentage: null, read_at: null },
      note: PEER_NO_NOTE,
      note_set: false,
      same_account_as_you: false,
    };
    expect(peerListResponseSchema.parse({ accounts: [account], hidden: 0 })).toEqual({
      accounts: [account],
      hidden: 0,
    });
    expect(() =>
      peerListResponseSchema.parse({ accounts: [{ ...account, config_dir: '/x' }], hidden: 0 }),
    ).toThrow();
    // Null would print as "models: none", the opposite of any name.
    expect(() =>
      peerListResponseSchema.parse({ accounts: [{ ...account, models: null }], hidden: 0 }),
    ).toThrow();
    expect(PEER_NO_NOTE).toMatch(/^[\x20-\x7e]+$/);
  });

  it('reads the chats list strictly', () => {
    const entry = {
      chat_id: chat,
      title: null,
      account: 'work',
      account_id: 1,
      provider: 'claude-code',
      model: 'opus',
      effort: null,
      status: 'running',
      access: 'read',
      lifetime: 'caller',
      open_ask: null,
      last_report_at: null,
      owner_took_over: false,
    };
    expect(peerChatsResponseSchema.parse({ chats: [entry], more: false }).chats).toEqual([entry]);
    expect(() =>
      peerChatsResponseSchema.parse({ chats: [{ ...entry, report: 'x' }], more: false }),
    ).toThrow();
  });
});
