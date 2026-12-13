import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { Account } from '@puddle/shared';
import type { SessionRefContext } from '../../../src/agents/adapter.js';
import { antigravityHome } from '../../../src/agents/antigravity/account-env.js';
import { resolveAntigravityRef } from '../../../src/agents/antigravity/conversations.js';
import { antigravity } from '../../../src/agents/antigravity/index.js';

/**
 * Antigravity mints its own conversation ids and has no flag to preset one,
 * so Puddle snapshots the ids before a launch and adopts only one that
 * appeared since, which Antigravity's own workspace cache names for this
 * worktree. Where the files live comes from Google's docs and the 1.5.30 log
 * (the two disagree, so both folders are read): one `<id>.db` per
 * conversation under `antigravity-cli/conversations` (docs) or
 * `antigravity/conversations` (log), a `brain/<id>/` folder per conversation
 * (hooks docs) and `cache/last_conversations.json`, mapping a workspace to its
 * latest conversation (resume docs). No real conversation has been seen.
 */
const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const OLD = '1d6b7f0e-0000-4000-8000-000000000001';
const NEW = '1d6b7f0e-0000-4000-8000-000000000002';
const ELSEWHERE = '1d6b7f0e-0000-4000-8000-000000000003';
const OTHER_NEW = '1d6b7f0e-0000-4000-8000-000000000004';

function store() {
  const configDir = mkdtempSync(join(tmpdir(), 'puddle-agy-conv-'));
  dirs.push(configDir);
  const gemini = join(antigravityHome(configDir), '.gemini');
  const account = { id: 1, config_dir: configDir } as Account;
  const worktree = join(configDir, 'work', 'repo');
  const other = join(configDir, 'work', 'other');
  return {
    account,
    worktree,
    other,
    database(id: string, folder: 'antigravity-cli' | 'antigravity' = 'antigravity-cli') {
      const dir = join(gemini, folder, 'conversations');
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${id}.db`), '');
      writeFileSync(join(dir, `${id}.db-wal`), '');
    },
    brain(id: string) {
      mkdirSync(join(gemini, 'antigravity-cli', 'brain', id), { recursive: true });
    },
    cache(map: unknown) {
      const dir = join(gemini, 'antigravity-cli', 'cache');
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, 'last_conversations.json'),
        typeof map === 'string' ? map : JSON.stringify(map),
      );
    },
  };
}

function context(worktree: string, extra: Partial<SessionRefContext> = {}): SessionRefContext {
  return {
    sessionId: 'placement',
    worktreePath: worktree,
    createdAt: '2026-12-13T00:00:00.000Z',
    ...extra,
  };
}

describe('Antigravity conversation snapshot (K23)', () => {
  it('lists every id in both folders and the brain, another workspace’s included', async () => {
    const s = store();
    expect([...(await antigravity.existingSessionRefs!(s.worktree, s.account))]).toEqual([]);
    s.database(OLD);
    s.database(NEW, 'antigravity');
    s.brain(OTHER_NEW);
    s.database(ELSEWHERE);
    s.cache({ [s.other]: ELSEWHERE, [s.worktree]: OLD });
    // Names that are not conversation ids are ignored.
    s.database('not an id');
    s.brain('.hidden');
    // K23 review: an id that existed before the launch is never this launch's,
    // whichever workspace the cache names it for.
    expect([...(await antigravity.existingSessionRefs!(s.worktree, s.account))].sort()).toEqual(
      [OLD, NEW, OTHER_NEW, ELSEWHERE].sort(),
    );
  });

  it('offers a resume only the ids another workspace does not hold alone', async () => {
    const s = store();
    s.database(OLD);
    s.database(NEW, 'antigravity');
    s.database(ELSEWHERE);
    s.cache({ [s.other]: ELSEWHERE, [s.worktree]: OLD });
    expect([...(await antigravity.resumeCandidates!(s.worktree, s.account))].sort()).toEqual(
      [OLD, NEW].sort(),
    );
    // A cache that cannot be read leaves nothing out.
    s.cache('{"torn"');
    expect([...(await antigravity.resumeCandidates!(s.worktree, s.account))].sort()).toEqual(
      [OLD, NEW, ELSEWHERE].sort(),
    );
  });

  it('keeps every id when the workspace cache cannot be read', async () => {
    const s = store();
    s.database(OLD);
    s.database(ELSEWHERE);
    s.cache('{"torn"');
    expect([...(await antigravity.existingSessionRefs!(s.worktree, s.account))].sort()).toEqual(
      [OLD, ELSEWHERE].sort(),
    );
  });

  it('never adopts a conversation from before the launch that it later opened', async () => {
    // K23 review: another workspace's conversation, opened inside this
    // session through /resume after its launch, once that workspace's cache
    // entry has moved on. It is not new, so it is never this launch's.
    const s = store();
    s.database(ELSEWHERE);
    s.cache({ [s.other]: ELSEWHERE });
    const prior = new Set(await antigravity.existingSessionRefs!(s.worktree, s.account));
    s.database(OTHER_NEW);
    s.cache({ [s.other]: OTHER_NEW, [s.worktree]: ELSEWHERE });
    expect(
      await antigravity.discoverSessionRef!(
        s.worktree,
        s.account,
        context(s.worktree, { priorRefs: prior }),
      ),
    ).toBe(null);
  });
});

describe('Antigravity new-conversation discovery (K23)', () => {
  it('adopts only the id that appeared since the snapshot, which this workspace names', async () => {
    const s = store();
    s.database(OLD);
    s.cache({ [s.worktree]: OLD });
    const prior = new Set(await antigravity.existingSessionRefs!(s.worktree, s.account));
    s.database(NEW);
    s.cache({ [s.worktree]: NEW });
    expect(
      await antigravity.discoverSessionRef!(
        s.worktree,
        s.account,
        context(s.worktree, { priorRefs: prior }),
      ),
    ).toBe(NEW);
  });

  it('never adopts the newest conversation in the folder without a snapshot', async () => {
    const s = store();
    s.database(NEW);
    s.cache({ [s.worktree]: NEW });
    expect(await antigravity.discoverSessionRef!(s.worktree, s.account, context(s.worktree))).toBe(
      null,
    );
    expect(await antigravity.discoverSessionRef!(s.worktree, s.account)).toBe(null);
  });

  it('rejects an id that was there before, or that another workspace names', async () => {
    const s = store();
    s.database(OLD);
    s.cache({ [s.worktree]: OLD });
    const prior = new Set([OLD]);
    // The cache still names the old conversation: nothing new here.
    expect(
      await antigravity.discoverSessionRef!(
        s.worktree,
        s.account,
        context(s.worktree, { priorRefs: prior }),
      ),
    ).toBe(null);
    // A new conversation, but another workspace's.
    s.database(ELSEWHERE);
    s.cache({ [s.worktree]: OLD, [s.other]: ELSEWHERE });
    expect(
      await antigravity.discoverSessionRef!(
        s.worktree,
        s.account,
        context(s.worktree, { priorRefs: prior }),
      ),
    ).toBe(null);
    // Once this worktree names it too, the new conversation is this worktree's.
    s.cache({ [s.worktree]: ELSEWHERE, [s.other]: ELSEWHERE });
    expect(
      await antigravity.discoverSessionRef!(
        s.worktree,
        s.account,
        context(s.worktree, { priorRefs: prior }),
      ),
    ).toBe(ELSEWHERE);
  });

  it('adopts nothing while two new conversations could be this one', async () => {
    const s = store();
    const prior = new Set<string>();
    s.database(NEW);
    s.database(OTHER_NEW); // unnamed by the cache: a concurrent launch or a subagent
    s.cache({ [s.worktree]: NEW });
    expect(
      await antigravity.discoverSessionRef!(
        s.worktree,
        s.account,
        context(s.worktree, { priorRefs: prior }),
      ),
    ).toBe(null);
    // Once the other is known to be another session's, the new one is clear.
    expect(
      await antigravity.discoverSessionRef!(
        s.worktree,
        s.account,
        context(s.worktree, { priorRefs: prior, excludeRefs: new Set([OTHER_NEW]) }),
      ),
    ).toBe(NEW);
    // One another session already holds is never adopted.
    expect(
      await antigravity.discoverSessionRef!(
        s.worktree,
        s.account,
        context(s.worktree, { priorRefs: prior, excludeRefs: new Set([NEW, OTHER_NEW]) }),
      ),
    ).toBe(null);
  });

  it('needs the conversation’s own files, not just the cache’s word', async () => {
    const s = store();
    s.cache({ [s.worktree]: NEW });
    expect(
      await antigravity.discoverSessionRef!(
        s.worktree,
        s.account,
        context(s.worktree, { priorRefs: new Set() }),
      ),
    ).toBe(null);
  });

  it('matches a Windows workspace spelled another way', async () => {
    const s = store();
    s.database(NEW);
    s.cache({ 'c:\\Work\\Repo': NEW });
    const prior = new Set<string>();
    expect(
      await resolveAntigravityRef(s.account.config_dir, 'C:\\work\\repo', prior, {
        deadlineMs: 0,
        platform: 'win32',
      }),
    ).toBe(NEW);
    expect(
      await resolveAntigravityRef(s.account.config_dir, 'C:\\work\\repo', prior, {
        deadlineMs: 0,
        platform: 'linux',
      }),
    ).toBe(null);
  });
});

describe('Antigravity capture after launch (K23)', () => {
  it('waits for the new conversation, then names it', async () => {
    const s = store();
    s.database(OLD);
    const prior = new Set([OLD]);
    let ticks = 0;
    const found = await resolveAntigravityRef(s.account.config_dir, s.worktree, prior, {
      deadlineMs: 10_000,
      intervalMs: 1,
      sleep: async () => {
        if (++ticks === 3) {
          s.database(NEW);
          s.cache({ [s.worktree]: NEW });
        }
      },
    });
    expect(found).toBe(NEW);
    expect(ticks).toBe(3);
  });

  it('gives up at its deadline without guessing', async () => {
    const s = store();
    s.database(OLD);
    s.database(NEW); // new, but no workspace has named it yet
    let clock = 0;
    let ticks = 0;
    const found = await resolveAntigravityRef(s.account.config_dir, s.worktree, new Set([OLD]), {
      deadlineMs: 1_000,
      intervalMs: 150,
      now: () => clock,
      sleep: async (ms) => {
        ticks += 1;
        clock += ms;
      },
    });
    expect(found).toBe(null);
    expect(ticks).toBe(7);
  });

  it('names the conversation at once when it is already there', async () => {
    const s = store();
    s.database(OLD);
    s.database(NEW);
    s.cache({ [s.worktree]: NEW });
    const ref = await antigravity.resolveSessionRef(
      { worktreePath: s.worktree, sessionId: 'placement-id', skipPermissions: false },
      s.account,
      new Set([OLD]),
    );
    expect(ref).toBe(NEW);
  });
});

describe('Antigravity ref checks (K23)', () => {
  it('rejects a ref only when the cache puts it solely in another workspace', async () => {
    const s = store();
    s.database(NEW);
    s.database(ELSEWHERE);
    s.cache({ [s.other]: ELSEWHERE, [s.worktree]: NEW });
    const ctx = context(s.worktree);
    expect(await antigravity.sessionRefMatches!(NEW, ctx, s.account)).toBe(true);
    expect(await antigravity.sessionRefMatches!(ELSEWHERE, ctx, s.account)).toBe(false);
    // Unnamed by the cache (an older conversation of this worktree): not a mismatch.
    expect(await antigravity.sessionRefMatches!(OLD, ctx, s.account)).toBe(true);
  });

  it('knows a conversation by its files, and one with none as gone', async () => {
    const s = store();
    s.brain(NEW);
    s.database(OLD, 'antigravity');
    expect(await antigravity.hasConversation!(NEW, s.account)).toBe(true);
    expect(await antigravity.hasConversation!(OLD, s.account)).toBe(true);
    expect(await antigravity.hasConversation!(ELSEWHERE, s.account)).toBe(false);
  });
});
