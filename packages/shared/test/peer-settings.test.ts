import { describe, expect, it } from 'vitest';
import {
  PEER_ACCESS,
  PEER_LIMIT_KEYS,
  PEER_NOTE_MAX_CHARS,
  PEER_SETTINGS_FEATURE,
  PROTOCOL_VERSION,
  accountSchema,
  mergePeerLimits,
  mergeProfileSettingsPatch,
  patchAccountRequestSchema,
  peerAccessSchema,
  peerLimitsSchema,
  peerLimitsUpdateSchema,
  peerNoteSchema,
  profileSettingsSchema,
  sessionPeerControlRequestSchema,
  sessionSchema,
  supportsApplicationFeature,
} from '../src/index.js';

/**
 * The owner settings of peer agents (application 28.105, roadmap X7): the
 * profile's `peerControl` and `peerLimits`, the account's `peer_access` and
 * `peer_note`, and the chat's own `peer_control`. Puddle sets no default limit
 * (roadmap D25): every limit starts unset, which means no limit.
 */
describe('peer settings (28.105)', () => {
  it('is a feature of 28.105 this build serves', () => {
    expect(PEER_SETTINGS_FEATURE).toEqual({ major: 28, minor: 105 });
    expect(supportsApplicationFeature(PROTOCOL_VERSION, PEER_SETTINGS_FEATURE)).toBe(true);
  });

  it('starts with peer control off, every limit unset and neverSkip false', () => {
    const settings = profileSettingsSchema.parse({});
    expect(settings.peerControl).toBe(false);
    expect(settings.peerLimits).toEqual({ neverSkip: false });
    for (const key of PEER_LIMIT_KEYS) expect(settings.peerLimits).not.toHaveProperty(key);
    // Not the earlier defaults the owner declined (2, 3, 12, 24, 6 and 300).
    expect(Object.values(settings.peerLimits)).toEqual([false]);
  });

  it('lists the nine limits of roadmap 3.6', () => {
    expect([...PEER_LIMIT_KEYS].sort()).toEqual(
      [
        'maxAskDeadline',
        'maxAsksPerDay',
        'maxChildren',
        'maxDepth',
        'maxLive',
        'maxMovesPerDay',
        'maxOpenAsks',
        'maxStartsPer10Min',
        'maxStartsPerDay',
      ].sort(),
    );
  });

  it('refuses a limit of 0, a negative or a fraction, and takes 1 and larger whole numbers', () => {
    for (const key of PEER_LIMIT_KEYS) {
      for (const bad of [0, -1, -12, 1.5, 0.5, Number.NaN, Infinity, '3', null, true])
        expect(peerLimitsSchema.safeParse({ [key]: bad }).success, `${key} ${String(bad)}`).toBe(
          false,
        );
      for (const good of [1, 2, 3, 12, 300, 100_000])
        expect(peerLimitsSchema.parse({ [key]: good })[key], `${key} ${good}`).toBe(good);
      // An update takes the same values, and null as well.
      // A settings PATCH, the only write path, refuses them.
      const previous = profileSettingsSchema.parse({});
      for (const bad of [0, -1, 1.5]) {
        expect(peerLimitsUpdateSchema.safeParse({ [key]: bad }).success).toBe(false);
        expect(
          mergeProfileSettingsPatch(previous, { peerLimits: { [key]: bad } }).success,
          `${key} ${bad}`,
        ).toBe(false);
      }
      expect(peerLimitsUpdateSchema.parse({ [key]: 1 })).toEqual({ [key]: 1 });
      expect(peerLimitsUpdateSchema.parse({ [key]: null })).toEqual({ [key]: null });
    }
    expect(peerLimitsSchema.safeParse({ neverSkip: 'yes' }).success).toBe(false);
  });

  it('clears a set limit with null and keeps one an update leaves out', () => {
    const previous = profileSettingsSchema.parse({
      peerLimits: { maxDepth: 2, maxChildren: 3, neverSkip: true },
    });
    const cleared = mergeProfileSettingsPatch(previous, { peerLimits: { maxDepth: null } });
    expect(cleared.success).toBe(true);
    expect(cleared.data?.peerLimits).toEqual({ maxChildren: 3, neverSkip: true });
    expect(cleared.data?.peerLimits).not.toHaveProperty('maxDepth');
    // The stored form holds no null.
    expect(JSON.stringify(cleared.data)).not.toContain('null');

    const set = mergeProfileSettingsPatch(previous, { peerLimits: { maxOpenAsks: 4 } });
    expect(set.data?.peerLimits).toEqual({
      maxDepth: 2,
      maxChildren: 3,
      maxOpenAsks: 4,
      neverSkip: true,
    });

    // A patch without peerLimits keeps every limit and changes the other keys.
    const other = mergeProfileSettingsPatch(previous, { peerControl: true });
    expect(other.data?.peerControl).toBe(true);
    expect(other.data?.peerLimits).toEqual(previous.peerLimits);

    // neverSkip is not a limit: it is set and kept, never cleared by null.
    const skip = mergeProfileSettingsPatch(previous, { peerLimits: { neverSkip: false } });
    expect(skip.data?.peerLimits).toEqual({ maxDepth: 2, maxChildren: 3, neverSkip: false });
    expect(peerLimitsUpdateSchema.safeParse({ neverSkip: null }).success).toBe(false);

    expect(
      mergePeerLimits({ neverSkip: false, maxLive: 5 }, { maxLive: null, maxDepth: 1 }),
    ).toEqual({ neverSkip: false, maxDepth: 1 });
  });

  it('reads a stored limit it cannot take as unset rather than refusing the whole profile', () => {
    // What a later build might store, read after a rollback to this one.
    for (const bad of [0, -1, 1.5, 'ten', null, true, { minutes: 5 }]) {
      for (const key of PEER_LIMIT_KEYS) {
        const settings = profileSettingsSchema.parse({
          autoContinue: true,
          peerControl: true,
          peerLimits: { [key]: bad, maxLive: 4, neverSkip: true },
        });
        expect(settings.autoContinue).toBe(true);
        expect(settings.peerControl).toBe(true);
        if (key !== 'maxLive') {
          expect(settings.peerLimits[key], `${key} ${JSON.stringify(bad)}`).toBeUndefined();
          expect(settings.peerLimits).toEqual({ maxLive: 4, neverSkip: true });
          // Gone from the stored form a later save writes.
          expect(JSON.parse(JSON.stringify(settings.peerLimits))).toEqual({
            maxLive: 4,
            neverSkip: true,
          });
        }
      }
    }
    // A neverSkip or a whole peerLimits it cannot take reads as the default.
    expect(profileSettingsSchema.parse({ peerLimits: { neverSkip: 'yes' } }).peerLimits).toEqual({
      neverSkip: false,
    });
    for (const peerLimits of ['none', 3, null, [1]])
      expect(profileSettingsSchema.parse({ peerLimits }).peerLimits).toEqual({ neverSkip: false });
    // A PATCH that leaves peerLimits out still saves, dropping the unreadable limit.
    const previous = profileSettingsSchema.parse({ peerLimits: { maxDepth: 0, maxLive: 2 } });
    const saved = mergeProfileSettingsPatch(previous, { autoContinue: true });
    expect(saved.success).toBe(true);
    expect(JSON.parse(JSON.stringify(saved.data?.peerLimits))).toEqual({
      maxLive: 2,
      neverSkip: false,
    });
  });

  it('refuses an update with an unknown limit, a bad value or no object, naming the field', () => {
    const previous = profileSettingsSchema.parse({ peerLimits: { maxDepth: 2 } });
    for (const peerLimits of [{ maxDepht: 2 }, { maxDepth: 0 }, null, 3, 'none', []]) {
      const result = mergeProfileSettingsPatch(previous, { peerLimits });
      expect(result.success, JSON.stringify(peerLimits)).toBe(false);
      expect(result.error?.issues[0]?.path[0]).toBe('peerLimits');
    }
    expect(mergeProfileSettingsPatch(previous, { peerControl: 'on' }).success).toBe(false);
  });

  it('keeps the shallow merge of every other key exactly as before', () => {
    const previous = profileSettingsSchema.parse({ autoContinue: true, historySkill: false });
    const merged = mergeProfileSettingsPatch(previous, { autoContinue: false, extra: 1 });
    expect(merged.data).toEqual(
      profileSettingsSchema.parse({ ...previous, autoContinue: false, extra: 1 }),
    );
  });

  it('takes the four peer access values and nothing else', () => {
    expect([...PEER_ACCESS]).toEqual(['full', 'call_only', 'start_only', 'off']);
    for (const value of PEER_ACCESS) expect(peerAccessSchema.parse(value)).toBe(value);
    for (const value of ['', 'on', 'FULL', null, 1])
      expect(peerAccessSchema.safeParse(value).success).toBe(false);
  });

  it('refuses a note over 280 characters, counted as characters, and one with a control character', () => {
    expect(PEER_NOTE_MAX_CHARS).toBe(280);
    expect(peerNoteSchema.parse('a'.repeat(280))).toBe('a'.repeat(280));
    expect(peerNoteSchema.safeParse('a'.repeat(281)).success).toBe(false);
    // 280 emoji are 560 UTF-16 units and still 280 characters.
    expect(peerNoteSchema.safeParse('\u{1F600}'.repeat(280)).success).toBe(true);
    expect(peerNoteSchema.safeParse('\u{1F600}'.repeat(281)).success).toBe(false);
    for (const bad of ['two\nlines', 'a\rb', 'tab\there', 'bell\u0007', 'c1\u0085'])
      expect(peerNoteSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
    expect(peerNoteSchema.parse('')).toBe('');
  });

  it('patches an account with an access, a note or null, and refuses the rest', () => {
    expect(patchAccountRequestSchema.parse({ peer_access: 'call_only' })).toEqual({
      peer_access: 'call_only',
    });
    expect(patchAccountRequestSchema.parse({ peer_note: null })).toEqual({ peer_note: null });
    expect(patchAccountRequestSchema.parse({ peer_note: 'Reviews.' })).toEqual({
      peer_note: 'Reviews.',
    });
    expect(patchAccountRequestSchema.safeParse({ peer_note: 'a'.repeat(281) }).success).toBe(false);
    expect(patchAccountRequestSchema.safeParse({ peer_access: 'sometimes' }).success).toBe(false);
  });

  it('reads accounts and sessions with or without the new fields', () => {
    const account = {
      id: 1,
      profile_id: 'aaaaaaaaaa',
      agent_type: 'codex',
      label: 'work',
      config_dir: '/x',
      skip_permissions_default: false,
      logged_in: true,
      created_at: '2026-12-21T00:00:00.000Z',
    };
    // An older daemon sends neither field.
    expect(accountSchema.parse(account)).toEqual(account);
    expect(accountSchema.parse({ ...account, peer_access: 'off', peer_note: null })).toMatchObject({
      peer_access: 'off',
      peer_note: null,
    });
    // A reply is read tolerantly, so one account never makes the list unreadable.
    // An access this build does not know allows nothing, as the daemon reads it.
    expect(accountSchema.parse({ ...account, peer_access: 'maybe' }).peer_access).toBe('off');
    for (const note of ['a'.repeat(281), 'two\nlines'])
      expect(accountSchema.parse({ ...account, peer_note: note }).peer_note).toBe(note);
    expect(accountSchema.safeParse({ ...account, peer_note: 3 }).success).toBe(false);
    // The account PATCH stays strict.
    expect(patchAccountRequestSchema.safeParse({ peer_note: 'two\nlines' }).success).toBe(false);

    const session = {
      id: '00000000-0000-4000-8000-000000000000',
      project_id: 'bbbbbbbbbb',
      account_id: 1,
      worktree_path: '/w',
      base_branch: 'main',
      branch: 'main',
      separate_branch: false,
      kind: 'agent',
      agent_type: 'codex',
      agent_session_ref: null,
      title: null,
      status: 'running',
      skip_permissions: false,
      created_at: '2026-12-21T00:00:00.000Z',
      updated_at: '2026-12-21T00:00:00.000Z',
      last_activity_at: null,
    };
    expect(sessionSchema.parse(session)).not.toHaveProperty('peer_control');
    for (const value of [true, false, null])
      expect(sessionSchema.parse({ ...session, peer_control: value }).peer_control).toBe(value);
  });

  it('takes a per-chat switch of true, false or null, and nothing else', () => {
    for (const value of [true, false, null])
      expect(sessionPeerControlRequestSchema.parse({ peer_control: value })).toEqual({
        peer_control: value,
      });
    for (const body of [{}, { peer_control: 'on' }, { peer_control: true, extra: 1 }, null])
      expect(sessionPeerControlRequestSchema.safeParse(body).success, JSON.stringify(body)).toBe(
        false,
      );
  });
});
