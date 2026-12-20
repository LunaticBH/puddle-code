/**
 * The artifact row actions (artifacts and schedules A4, roadmap 3.1, 3.3, D4,
 * D5 and D22).
 *
 * As for A2, the web tests have no DOM library and include only
 * `test/**\/*.test.ts`, so the popover is not mounted. Its every decision is a
 * pure function in `artifact-actions.ts`, and its one request is the runner in
 * `queries.ts`. These tests drive both, the runner through a real QueryClient
 * with the transport mocked. The browser check `test/dev/artifacts.mjs` mounts
 * the popover itself.
 */
import { QueryClient } from '@tanstack/react-query';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  ARTIFACT_CHAT_LIMITS,
  PROTOCOL_VERSION,
  artifactChatSchema,
  type Account,
  type Session,
} from '@puddle/shared';

const api = vi.fn<(method: string, path: string, body?: unknown) => Promise<unknown>>();
vi.mock('../../src/lib/transport/api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  api: (method: string, path: string, body?: unknown) => api(method, path, body),
}));

const { ApiError } = await import('../../src/lib/transport/api');
const { parseArtifactIndex } = await import('../../src/features/artifacts/index-parser');
const {
  artifactActionPlan,
  artifactActionsOffered,
  artifactChatRequest,
  artifactKey,
  artifactPublisher,
  chosenArtifactAccount,
  sameArtifactRequest,
  defaultArtifactAccount,
  earlierLinks,
} = await import('../../src/features/artifacts/artifact-actions');
const { artifactChatSender, ARTIFACT_CHAT_LOST } =
  await import('../../src/features/artifacts/queries');

const PROJECT = '00000000a1';
const FOLDER = '/preview/puddle-chats/notes';
const AT = '2026-12-19T10:00:00.000Z';
const CODE_A = 'https://claude.ai/code/artifact/0b5c2a8e-1f2d-4c3b-9a8e-7d6c5b4a3f21';
const CODE_B = 'https://claude.ai/code/artifact/7e1d2c3b-4a5f-4e6d-8c7b-9a0f1e2d3c4b';
const APP = 'https://claude.ai/artifact/reading-plan-01';

const account = (id: number, label: string, extra: Partial<Account> = {}): Account => ({
  id,
  profile_id: '0000000001',
  agent_type: 'claude-code',
  label,
  config_dir: `/accounts/${id}`,
  skip_permissions_default: false,
  logged_in: true,
  created_at: AT,
  ...extra,
});
const WORK = account(1, 'work');
const PERSONAL = account(2, 'personal');
const ACCOUNTS = [WORK, PERSONAL];

const chat = (id: string, accountId: number | null, activity: string): Session =>
  ({
    id,
    project_id: PROJECT,
    account_id: accountId,
    worktree_path: FOLDER,
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'claude-code',
    agent_session_ref: null,
    title: null,
    status: 'waiting_input',
    skip_permissions: false,
    created_at: AT,
    updated_at: AT,
    last_activity_at: activity,
  }) as Session;

/** The one artifact an index of `lines` holds, for its rows. */
function artifactOf(...rows: string[]) {
  const index = parseArtifactIndex(
    [
      '| Title | Local file | Link | Publishing account |',
      '| --- | --- | --- | --- |',
      ...rows,
    ].join('\n'),
  );
  expect(index.artifacts).toHaveLength(1);
  return index.artifacts[0]!;
}
const rowOf = (...rows: string[]) => artifactOf(...rows).current;

afterEach(() => {
  api.mockReset();
});

describe('the publisher and the default account', () => {
  it('defaults to the other logged-in account when the label matches one account', () => {
    const row = rowOf(`| Plan | artifacts/plan.html | ${CODE_A} | work |`);
    expect(artifactPublisher(row, ACCOUNTS)?.id).toBe(WORK.id);
    // Even when the latest chat was on the publisher.
    const sessions = [chat('00000000-0000-4000-8000-000000000001', WORK.id, AT)];
    expect(defaultArtifactAccount(row, ACCOUNTS, sessions, PROJECT)).toBe(PERSONAL.id);
  });

  it("defaults to the latest chat's account otherwise", () => {
    const row = rowOf(`| Plan | artifacts/plan.html | ${CODE_A} | someone else |`);
    expect(artifactPublisher(row, ACCOUNTS)).toBeNull();
    const sessions = [
      chat('00000000-0000-4000-8000-000000000001', WORK.id, '2026-12-19T09:00:00.000Z'),
      chat('00000000-0000-4000-8000-000000000002', PERSONAL.id, '2026-12-19T11:00:00.000Z'),
      // Another project's newer chat does not count.
      {
        ...chat('00000000-0000-4000-8000-000000000003', WORK.id, '2026-12-19T12:00:00.000Z'),
        project_id: '0000000002',
      },
    ];
    expect(defaultArtifactAccount(row, ACCOUNTS, sessions, PROJECT)).toBe(PERSONAL.id);
    // With no chat, the first account offered.
    expect(defaultArtifactAccount(row, ACCOUNTS, [], PROJECT)).toBe(WORK.id);
    // A chat on a signed-out account is skipped.
    const signedOut = [WORK, { ...PERSONAL, logged_in: false }];
    expect(defaultArtifactAccount(row, signedOut, sessions, PROJECT)).toBe(WORK.id);
  });

  it('follows the default once the accounts arrive, and keeps a choice the owner made', () => {
    const row = rowOf(`| Plan | artifacts/plan.html | ${CODE_A} | work |`);
    // Opened before the accounts were read: nothing chosen, and no "Sign in" while they load.
    expect(chosenArtifactAccount(null, row, [], [], PROJECT)).toBeNull();
    const pending = artifactActionPlan(row, [], null, { accountsPending: true });
    expect(pending.blocked).toBe('Reading the accounts…');
    expect(pending.action).toBeNull();
    // The same popover, once they arrive, defaults as if it had opened then.
    expect(chosenArtifactAccount(null, row, ACCOUNTS, [], PROJECT)).toBe(PERSONAL.id);
    // An owner's choice stands while it is still offered, and falls back when it is not.
    expect(chosenArtifactAccount(WORK.id, row, ACCOUNTS, [], PROJECT)).toBe(WORK.id);
    const signedOut = [{ ...WORK, logged_in: false }, PERSONAL];
    expect(chosenArtifactAccount(WORK.id, row, signedOut, [], PROJECT)).toBe(PERSONAL.id);
  });

  it('offers only logged-in Claude Code accounts', () => {
    const row = rowOf(`| Plan | artifacts/plan.html | ${CODE_A} | work |`);
    const codex = account(3, 'codex', { agent_type: 'codex' });
    const out = account(4, 'away', { logged_in: false });
    const plan = artifactActionPlan(row, [WORK, codex, out], WORK.id);
    expect(plan.choices.map((entry) => entry.id)).toEqual([WORK.id]);
  });
});

describe('the action follows the row and the account', () => {
  it('picks Update in place when the chosen account is the publisher', () => {
    const row = rowOf(`| Plan | artifacts/plan.html | ${CODE_A} | work |`);
    const plan = artifactActionPlan(row, ACCOUNTS, WORK.id);
    expect(plan.action).toBe('update');
    expect(plan.line).toBe('This account published it, so it can update the same link.');
    expect(plan.saveLive).toBeNull();
  });

  it('picks Publish for a row with no link and Republish otherwise', () => {
    const unpublished = rowOf('| Notes | artifacts/notes.md |  |  |');
    expect(artifactActionPlan(unpublished, ACCOUNTS, WORK.id).action).toBe('publish');
    const row = rowOf(`| Plan | artifacts/plan.html | ${CODE_A} | work |`);
    const plan = artifactActionPlan(row, ACCOUNTS, PERSONAL.id);
    expect(plan.action).toBe('republish');
    expect(plan.line).toBe('Edits made to the old page in the browser are not in the local file.');
  });

  it('offers Save the live page first only when the publisher is logged in', () => {
    const row = rowOf(`| Plan | artifacts/plan.html | ${CODE_A} | work |`);
    expect(artifactActionPlan(row, ACCOUNTS, PERSONAL.id).saveLive?.id).toBe(WORK.id);
    const signedOut = [{ ...WORK, logged_in: false }, PERSONAL];
    const plan = artifactActionPlan(row, signedOut, PERSONAL.id);
    expect(plan.action).toBe('republish');
    expect(plan.saveLive).toBeNull();
    // No matched publisher, no offer.
    const unknown = rowOf(`| Plan | artifacts/plan.html | ${CODE_A} | someone |`);
    expect(artifactActionPlan(unknown, ACCOUNTS, PERSONAL.id).saveLive).toBeNull();
  });

  it('never matches a Claude app row by its label suffix, so it offers only Republish', () => {
    const row = rowOf(`| Plan | artifacts/plan.html | ${CODE_A} | work (Claude app) |`);
    const appWork = [account(1, 'work (Claude app)'), PERSONAL];
    expect(artifactPublisher(row, appWork)).toBeNull();
    for (const id of [1, PERSONAL.id]) {
      const plan = artifactActionPlan(row, appWork, id);
      expect(plan.action).toBe('republish');
      expect(plan.saveLive).toBeNull();
    }
  });

  it('never matches a Claude app row by its app link, so it offers only Republish', () => {
    const row = rowOf(`| Plan | artifacts/plan.html | ${APP} | work |`);
    expect(row.claudeApp).toBe(true);
    expect(artifactPublisher(row, ACCOUNTS)).toBeNull();
    const plan = artifactActionPlan(row, ACCOUNTS, WORK.id);
    expect(plan.action).toBe('republish');
    expect(plan.saveLive).toBeNull();
    // A Claude app row with no link is published.
    const unpublished = rowOf('| Plan | artifacts/plan.html |  | work (Claude app) |');
    expect(artifactActionPlan(unpublished, ACCOUNTS, WORK.id).action).toBe('publish');
  });

  it('shows the reason for a .jsx file and for no local copy, with no action', () => {
    const jsx = artifactActionPlan(rowOf('| Map | artifacts/map.jsx |  |  |'), ACCOUNTS, WORK.id);
    expect(jsx.blocked).toBe('Claude Code publishes only HTML and Markdown files');
    expect(jsx.action).toBeNull();
    const none = artifactActionPlan(rowOf(`| Shelf |  | ${CODE_A} | work |`), ACCOUNTS, WORK.id);
    expect(none.blocked).toBe('No local copy to publish from');
    expect(none.action).toBeNull();
    expect(none.saveLive).toBeNull();
  });

  it('refuses a link that is not an artifact link, which the route would refuse', () => {
    const plan = artifactActionPlan(
      rowOf('| Hours | artifacts/hours.html | https://example.org/hours | work |'),
      ACCOUNTS,
      WORK.id,
    );
    expect(plan.blocked).toBe('The link is not an artifact link, so it cannot be republished');
    expect(plan.action).toBeNull();
  });

  it('blocks a title the route would refuse as too long, with a plain reason', () => {
    const long = 'A'.repeat(ARTIFACT_CHAT_LIMITS.titleChars + 1);
    const plan = artifactActionPlan(
      rowOf(`| ${long} | artifacts/plan.html |  |  |`),
      ACCOUNTS,
      WORK.id,
    );
    expect(plan.blocked).toBe('The title is longer than 160 characters, so it cannot be sent');
    expect(plan.action).toBeNull();
    // At the limit it is sent, and the request passes the route's schema.
    const fits = rowOf(
      `| ${'A'.repeat(ARTIFACT_CHAT_LIMITS.titleChars)} | artifacts/plan.html |  |  |`,
    );
    expect(artifactActionPlan(fits, ACCOUNTS, WORK.id).action).toBe('publish');
    expect(
      artifactChatSchema.safeParse(artifactChatRequest(fits, 'publish', FOLDER, WORK.id)).success,
    ).toBe(true);
  });

  it('blocks a title or local file holding a control character', () => {
    for (const row of [
      rowOf('| Plan\tdraft | artifacts/plan.html |  |  |'),
      rowOf('| Plan | artifacts/pl\u0007an.html |  |  |'),
    ]) {
      const plan = artifactActionPlan(row, ACCOUNTS, WORK.id);
      expect(plan.blocked).toBe('The title or local file holds a control character');
      expect(plan.action).toBeNull();
    }
  });

  it('has no action without an account to choose', () => {
    const row = rowOf('| Notes | artifacts/notes.md |  |  |');
    const plan = artifactActionPlan(row, [], null);
    expect(plan.blocked).toBe('Sign in to a Claude Code account to publish');
    expect(plan.action).toBeNull();
  });
});

describe('the request', () => {
  it('builds each mode with the canonical link, and no link for Publish', () => {
    // An upper-case id with a trailing slash and an anchor reaches the request canonical.
    const written = `https://claude.ai/code/artifact/${CODE_A.slice(-36).toUpperCase()}/#top`;
    const row = rowOf(`| Plan | artifacts/plan.html | ${written} | work |`);
    expect(artifactChatRequest(row, 'republish', FOLDER, PERSONAL.id)).toEqual({
      mode: 'republish',
      worktree: FOLDER,
      file: 'artifacts/plan.html',
      account_id: PERSONAL.id,
      title: 'Plan',
      link: CODE_A,
    });
    expect(artifactChatRequest(row, 'save-live', FOLDER, WORK.id).link).toBe(CODE_A);
    const unpublished = rowOf('| Notes | artifacts/notes.md |  |  |');
    expect(artifactChatRequest(unpublished, 'publish', FOLDER, WORK.id)).toEqual({
      mode: 'publish',
      worktree: FOLDER,
      file: 'artifacts/notes.md',
      account_id: WORK.id,
      title: 'Notes',
    });
  });

  it('names an untitled row by its file', () => {
    const row = rowOf('|  | artifacts/notes.md |  |  |');
    expect(artifactChatRequest(row, 'publish', FOLDER, WORK.id).title).toBe('notes.md');
  });

  it('makes no request when the plan is built, as the popover opens', async () => {
    const row = rowOf(`| Plan | artifacts/plan.html | ${CODE_A} | work |`);
    defaultArtifactAccount(row, ACCOUNTS, [], PROJECT);
    artifactActionPlan(row, ACCOUNTS, PERSONAL.id);
    artifactChatSender({ qc: new QueryClient(), projectId: PROJECT, onStarted: () => {} });
    await Promise.resolve();
    expect(api).not.toHaveBeenCalled();
  });
});

describe('sending', () => {
  const body = {
    mode: 'publish' as const,
    worktree: FOLDER,
    file: 'artifacts/notes.md',
    account_id: WORK.id,
    title: 'Notes',
  };
  const started = chat('00000000-0000-4000-8000-0000000000aa', WORK.id, AT);

  it('sends once, through the artifact chat route, and opens the new chat once', async () => {
    api.mockResolvedValue({ session: started });
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    const onStarted = vi.fn();
    const sender = artifactChatSender({ qc, projectId: PROJECT, onStarted });
    const first = sender.send(body);
    // A second press while the first is in flight, and after it, sends nothing.
    expect(await sender.send(body)).toBeNull();
    expect(await first).toEqual({ kind: 'started', session: started });
    expect(await sender.send(body)).toBeNull();
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0]).toEqual(['POST', `/api/projects/${PROJECT}/artifacts/chats`, body]);
    expect(onStarted).toHaveBeenCalledTimes(1);
    expect(onStarted).toHaveBeenCalledWith(started);
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['sessions'] });
  });

  it('shows the "may have started" message after a lost reply and never resends', async () => {
    api.mockRejectedValue(new TypeError('Failed to fetch'));
    const qc = new QueryClient();
    const invalidate = vi.spyOn(qc, 'invalidateQueries');
    const onStarted = vi.fn();
    const sender = artifactChatSender({ qc, projectId: PROJECT, onStarted });
    expect(await sender.send(body)).toEqual({ kind: 'uncertain', message: ARTIFACT_CHAT_LOST });
    expect(ARTIFACT_CHAT_LOST).toBe('The request may have started a chat. Check the chat list.');
    expect(await sender.send(body)).toBeNull();
    expect(api).toHaveBeenCalledTimes(1);
    expect(onStarted).not.toHaveBeenCalled();
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['sessions'] });
  });

  it('reads a reply without the error envelope, or a server failure, as lost', async () => {
    for (const error of [
      new ApiError(502, 'unknown', 'POST failed with 502'),
      new ApiError(500, 'internal', 'boom'),
    ]) {
      api.mockReset();
      api.mockRejectedValue(error);
      const sender = artifactChatSender({
        qc: new QueryClient(),
        projectId: PROJECT,
        onStarted: () => {},
      });
      expect((await sender.send(body))?.kind).toBe('uncertain');
    }
  });

  it("shows the daemon's message for a definite refusal", async () => {
    api.mockRejectedValue(
      new ApiError(409, 'folder_trust_required', 'Open a chat in this project on personal once.'),
    );
    const onStarted = vi.fn();
    const sender = artifactChatSender({ qc: new QueryClient(), projectId: PROJECT, onStarted });
    expect(await sender.send(body)).toEqual({
      kind: 'refused',
      message: 'Open a chat in this project on personal once.',
    });
    expect(onStarted).not.toHaveBeenCalled();
    expect(api).toHaveBeenCalledTimes(1);
  });
});

describe('where the actions show', () => {
  it('hides the actions on a remote transport and on a host below 28.88', () => {
    expect(artifactActionsOffered(PROTOCOL_VERSION, false)).toBe(true);
    expect(artifactActionsOffered(PROTOCOL_VERSION, true)).toBe(false);
    expect(artifactActionsOffered({ major: 28, minor: 87 }, false)).toBe(false);
    expect(artifactActionsOffered(undefined, false)).toBe(false);
  });
});

describe('a row keeps its identity across refetches', () => {
  const parse = (...rows: string[]) =>
    parseArtifactIndex(
      [
        '| Title | Local file | Link | Publishing account |',
        '| --- | --- | --- | --- |',
        ...rows,
      ].join('\n'),
    );

  it('keys an artifact by its local file, so a row added above it keeps the key', () => {
    const plan = `| Plan | artifacts/plan.html | ${CODE_A} | work |`;
    const before = parse(plan).artifacts[0]!;
    const after = parse('| Notes | artifacts/notes.md |  |  |', plan).artifacts[1]!;
    expect(after.current.line).not.toBe(before.current.line);
    expect(artifactKey(after)).toBe(artifactKey(before));
    // A row with no local copy has only its line.
    expect(artifactKey(parse(`| Shelf |  | ${CODE_A} | work |`).artifacts[0]!)).toBe('line:3');
  });

  it('tells when the refetched row would send another request', () => {
    const opened = rowOf(`| Plan | artifacts/plan.html | ${CODE_A} | work |`);
    // The same row on another line is the same request.
    const moved = parse(
      '| Notes | artifacts/notes.md |  |  |',
      `| Plan | artifacts/plan.html | ${CODE_A} | work |`,
    ).artifacts[1]!.current;
    expect(sameArtifactRequest(opened, moved)).toBe(true);
    for (const now of [
      rowOf(`| Plan | artifacts/plan.html | ${CODE_B} | work |`),
      rowOf(`| Plan | artifacts/plan.html | ${CODE_A} | personal |`),
      rowOf(`| Plan two | artifacts/plan.html | ${CODE_A} | work |`),
      rowOf(`| Plan | artifacts/plan.htm | ${CODE_A} | work |`),
    ])
      expect(sameArtifactRequest(opened, now)).toBe(false);
  });
});

describe('publication history', () => {
  it('folds the older links, newest first, under Earlier links', () => {
    const artifact = artifactOf(
      `| Plan | artifacts/plan.html | ${CODE_A} | work |`,
      '| Plan | artifacts/plan.html |  |  |',
      `| Plan | artifacts/plan.html | ${CODE_B} | personal |`,
    );
    expect(artifact.current.link?.artifact?.url).toBe(CODE_B);
    const earlier = earlierLinks(artifact);
    // The row with no link has nothing to open and is not listed.
    expect(earlier.map((row) => row.link?.artifact?.url)).toEqual([CODE_A]);
    expect(earlier[0]!.account).toBe('work');
    expect(earlierLinks(artifactOf(`| Plan | artifacts/plan.html | ${CODE_A} | work |`))).toEqual(
      [],
    );
  });
});
