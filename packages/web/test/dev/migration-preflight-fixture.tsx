import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router';
import {
  accountSchema,
  migrationPreflightSchema,
  profileParitySchema,
  sessionSchema,
  supportsForkFeature,
  type MigrationPreflight,
} from '@puddle/shared';
import { TooltipProvider } from '../../src/components/ui/tooltip';
import { Toaster } from '../../src/components/ui/sonner';
import { SessionRow } from '../../src/features/workspace/sessions/sidebar/SessionRow';
import { selectProfile } from '../../src/features/profile/profile-store';
import { installBrowserTransport } from '../../src/lib/transport/browser-transport';
import { markProfileParityStale } from '../../src/lib/queries/parity-queries';
import { tokenStore } from '../../src/lib/transport/auth';
import { previewRequest } from '../../src/dev/preview/requests';
import { chatEntry, previewTranscriptReply } from '../../src/dev/preview/chat';
import { profile, project, repo, version } from '../../src/dev/preview/data';
import { FOLDER_TRUST_FEATURE } from '../../src/features/workspace/sessions/migration/folder-trust-line';
import { SKIP_DOWNGRADE_FEATURE } from '../../src/features/workspace/sessions/migration/permission-line';
import '../../src/styles/app.css';
import '../../src/features/workspace/sessions/session-sidebar.css';

/**
 * Synthetic data only: two accounts of one agent and six agent sessions on the first, each
 * with its own migration preflight and newest transcript page, the fifth stopped at its usage
 * limit and the sixth running without permission prompts (K12), which `personal` did not opt in
 * to. `hold()` holds transcript pages back with the preflights. `?fork=51` serves a host from before the preflight.
 * Every non-GET request is recorded in `requests`, and a migration answers like the daemon.
 * The profile parity report gives `personal` 62 percent left, and each read is recorded.
 * A fork 80 host also says for each session whether Claude Code asks on `personal` to trust its
 * folder (`folderTrust`), unless `state.noFolderTrust` is set. Two Codex accounts and a seventh
 * session on the first of them have no folder trust question (K16 review). An eighth Codex
 * session runs without permission prompts: a fork 86 host marks Codex in the agent list and, asked
 * with `permissions=1`, says a switch to `codex-personal`, which did not opt in, is refused (K25
 * review).
 */
const accounts = ['work', 'personal', 'codex-work', 'codex-personal'].map((label, index) =>
  accountSchema.parse({
    id: index + 1,
    profile_id: profile.id,
    agent_type: index < 2 ? 'claude-code' : 'codex',
    label,
    config_dir: `/preview/accounts/${label}`,
    skip_permissions_default: false,
    logged_in: true,
    created_at: profile.created_at,
  }),
);
const agentSession = (
  index: number,
  title: string,
  status: 'running' | 'waiting_input',
  limitReachedAt?: string,
  skipPermissions = false,
  agent: 'claude-code' | 'codex' = 'claude-code',
) =>
  sessionSchema.parse({
    id: `00000000-0000-4000-8000-0000000002${index}0`,
    project_id: project.id,
    account_id: accounts[agent === 'codex' ? 2 : 0]!.id,
    worktree_path: repo.path,
    base_branch: 'main',
    branch: 'preview/migrate',
    separate_branch: true,
    kind: 'agent',
    agent_type: agent,
    agent_session_ref: `preview-ref-${index}`,
    ...(limitReachedAt ? { limit_reached_at: limitReachedAt } : {}),
    title,
    status,
    skip_permissions: skipPermissions,
    created_at: profile.created_at,
    updated_at: profile.created_at,
    last_activity_at: profile.created_at,
  });
const sessions = [
  agentSession(1, 'Training in the background', 'running'),
  agentSession(2, 'Idle and quiet', 'waiting_input'),
  agentSession(3, 'Processes not checked', 'waiting_input'),
  agentSession(4, 'Changes after review', 'waiting_input'),
  agentSession(5, 'Stopped at its limit', 'waiting_input', '2026-12-10T08:00:00.000Z'),
  agentSession(6, 'Runs without prompts', 'waiting_input', undefined, true),
  // K16 review: an agent without the folder trust question.
  agentSession(7, 'Codex session', 'waiting_input', undefined, false, 'codex'),
  // K25 review: Codex keeps running a conversation with the permissions it saved.
  agentSession(8, 'Codex without prompts', 'waiting_input', undefined, true, 'codex'),
];
const parityAccount = (id: number, label: string, remaining: number) => ({
  account_id: id,
  label,
  logged_in: true,
  login_check: 'checked',
  retention_days: 3650,
  usage: {
    windows: null,
    captured_at: null,
    live_report: null,
    remaining_percentage: remaining,
    source: 'usage',
  },
  config: {
    shared_config: false,
    error: null,
    categories: Object.fromEntries(
      ['claude_md', 'skills', 'agents', 'output_styles', 'settings', 'mcp_servers', 'memory'].map(
        (category) => [category, { checked: false, items: [] }],
      ),
    ),
  },
  connectors: { state: 'not_checked', names: [], missing: [] },
});
const parity = profileParitySchema.parse({
  agent_type: 'claude-code',
  connectors_url: null,
  accounts: [parityAccount(1, 'work', 4), parityAccount(2, 'personal', 62.6)],
});
const fingerprint = (digit: string) => digit.repeat(64);
const entry = (pid: number, command: string, kind: 'mcp' | 'process', term = 'agent') => ({
  pid,
  term,
  command,
  kind,
  elapsed_seconds: 754,
});
const preflights = new Map<string, MigrationPreflight[]>(
  [
    [
      {
        busy: true,
        processes: [
          entry(4101, 'python train.py --epochs 50 --api-key [redacted]', 'process'),
          entry(4102, 'npm run dev', 'process', 'shell-2'),
          entry(4103, 'node', 'mcp'),
        ],
        omitted: 0,
        reason: null,
        fingerprint: fingerprint('a'),
      },
    ],
    [{ busy: false, processes: [], omitted: 0, reason: null, fingerprint: fingerprint('b') }],
    [
      {
        busy: false,
        processes: null,
        omitted: 0,
        reason: 'inspection_failed',
        fingerprint: fingerprint('c'),
      },
    ],
    [
      { busy: false, processes: [], omitted: 0, reason: null, fingerprint: fingerprint('d') },
      {
        busy: false,
        processes: [entry(4401, 'sleep 600', 'process')],
        omitted: 0,
        reason: null,
        fingerprint: fingerprint('e'),
      },
    ],
    [{ busy: false, processes: [], omitted: 0, reason: null, fingerprint: fingerprint('f') }],
    [{ busy: false, processes: [], omitted: 0, reason: null, fingerprint: fingerprint('1') }],
    [{ busy: false, processes: [], omitted: 0, reason: null, fingerprint: fingerprint('2') }],
    [{ busy: false, processes: [], omitted: 0, reason: null, fingerprint: fingerprint('3') }],
  ].map((answers, index) => [
    sessions[index]!.id,
    answers.map((answer) => migrationPreflightSchema.parse(answer)),
  ]),
);
/**
 * Each session's newest transcript page: the busy one ends on a Bash call with no result, the
 * one stopped at its limit on the limit's API error row after his message, the others on a reply.
 * The line reads the page for every session: a session's limit alone never decides it (K1 review).
 */
const transcripts = new Map(
  sessions.map((session, index) => [
    session.id,
    index === 0
      ? [
          chatEntry.user('u1', 0, 'Train it for 50 epochs'),
          // K15: a command still running, its call with no result yet.
          chatEntry.toolCall('t1', 1, 'toolu-train', 'Bash', 'python train.py', 'm1'),
        ]
      : index === 4
        ? [chatEntry.user('u1', 0, 'Fix the build'), chatEntry.error('e1', 1)]
        : [
            chatEntry.user('u1', 0, 'Fix the build'),
            chatEntry.assistant('a1', 1, 'Fixed and pushed.', 'm1'),
          ],
  ]),
);
/**
 * What each session's preflight says about the folder trust question on `personal` (fork 80): the
 * second session's folder was never trusted where it would go, so Claude Code asks there. The
 * Codex session's agent has no such question, so the host sends nothing for it.
 */
const folderTrust = [
  'carried',
  'asks',
  'trusted',
  'carried',
  'carried',
  'carried',
  null,
  null,
] as const;
/** The preflight each session currently answers: the first until a migration finds it changed. */
const current = new Map(sessions.map((session) => [session.id, 0]));
const preflightOf = (id: string) => preflights.get(id)![current.get(id)!]!;

export interface RecordedRequest {
  method: string;
  path: string;
  body: unknown;
}

export function mountMigrationPreflightFixture() {
  if (import.meta.env.MODE !== 'ui-preview') throw new Error('Use the daemon-free preview');
  const requests: RecordedRequest[] = [];
  const preflightReads: string[] = [];
  // The `account_id` each preflight read named (fork 80), null when it named none.
  const preflightTargets: (string | null)[] = [];
  // Whether each preflight read asked whether the switch is refused (fork 86).
  const preflightPermissions: boolean[] = [];
  const transcriptReads: string[] = [];
  const parityReads: string[] = [];
  // When each parity read was made (performance.now()), so a long run can tell a read the
  // one-minute cache allowed from one it should have shared.
  const parityReadTimes: number[] = [];
  const fork = Number(new URLSearchParams(location.search).get('fork'));
  const protocol = fork ? { ...version.protocol, fork } : version.protocol;
  // `?version=fail` answers /api/version with 500 until a script clears `versionFails`.
  // `hold()` keeps the next preflight answers back until the returned function is called.
  const state = {
    versionFails: new URLSearchParams(location.search).get('version') === 'fail',
    held: null as Promise<void> | null,
    // K12 review: the profile settings read answers 500 while set.
    settingsFail: false,
    // K16 review: the host could not say whether the agent asks to trust the folder.
    noFolderTrust: false,
  };
  const hold = () => {
    let release = () => undefined as void;
    state.held = new Promise<void>((resolve) => {
      release = () => {
        state.held = null;
        resolve();
      };
    });
    return release;
  };
  // What another view, such as Settings, leaves in the cache: the dialog only reads it.
  const warmParity = () =>
    client.setQueryData(['profile-parity', profile.id, 'claude-code'], parity);
  // What a login or an account change does to that report: marked stale, still held.
  const staleParity = () => markProfileParityStale(client, profile.id);
  // A continue message the host would refuse, as an older host may have stored (K1 review).
  // Only after an opening has read the profile's settings into the cache.
  const setContinueMessage = (text: string) =>
    client.setQueryData(['profile-settings', profile.id], (old: object | undefined) =>
      old ? { ...old, autoContinueTemplate: text } : old,
    );
  // K12: `personal` opts in to running without prompts and the profile gate is set to `gate`,
  // as the account and settings queries would answer after those changes.
  const allowSkip = (gate = true) => {
    client.setQueryData(['accounts', profile.id], (old: typeof accounts | undefined) =>
      (old ?? accounts).map((account) =>
        account.label === 'personal' ? { ...account, skip_permissions_default: true } : account,
      ),
    );
    client.setQueryData(['profile-settings', profile.id], (old: object | undefined) => ({
      ...old,
      allowSkipPermissions: gate,
    }));
  };
  // K12 review: the profile's settings are dropped from the cache and every later read fails,
  // so the dialog cannot tell whether the gate is open.
  const failSettings = () => {
    state.settingsFail = true;
    client.removeQueries({ queryKey: ['profile-settings', profile.id] });
  };
  // The session's next preflight answer, as if a background command started since.
  const advance = (id: string) =>
    current.set(id, Math.min(current.get(id)! + 1, preflights.get(id)!.length - 1));
  // A fork 86 host marks the agent whose switch it checks (K25 review).
  const checksDowngrade = supportsForkFeature(protocol, SKIP_DOWNGRADE_FEATURE);
  installBrowserTransport({
    scope: 'ui-preview',
    request: async (method, path, body) => {
      if (method === 'GET' && path.startsWith('/api/accounts')) return Response.json(accounts);
      if (method === 'GET' && path === '/api/agents')
        return Response.json(
          (['claude-code', 'codex'] as const).map((id) => ({
            id,
            display_name: id === 'codex' ? 'Codex' : 'Claude Code',
            capabilities: { resume: true, skip_permissions: true },
            ...(id === 'codex' && checksDowngrade ? { skip_downgrade_check: true } : {}),
          })),
        );
      if (method === 'GET' && path === `/api/profiles/${profile.id}/settings` && state.settingsFail)
        return Response.json(
          { error: { code: 'internal', message: 'The settings could not be read' } },
          { status: 500 },
        );
      if (method === 'GET' && path === '/api/version') {
        if (state.versionFails) {
          return Response.json(
            { error: { code: 'internal', message: 'The version could not be read' } },
            { status: 500 },
          );
        }
        return Response.json({ ...version, protocol });
      }
      if (method === 'GET' && path === `/api/profiles/${profile.id}/parity?agent=claude-code`) {
        parityReads.push(path);
        parityReadTimes.push(performance.now());
        return Response.json(parity);
      }
      const preflight = /^\/api\/sessions\/([^/?]+)\/migrate\/preflight(?:\?(.*))?$/.exec(path);
      if (method === 'GET' && preflight) {
        preflightReads.push(preflight[1]!);
        const query = new URLSearchParams(preflight[2] ?? '');
        const target = query.get('account_id');
        preflightTargets.push(target);
        preflightPermissions.push(query.get('permissions') === '1');
        if (state.held) await state.held;
        const answer = preflightOf(preflight[1]!);
        // Only a fork 80 host answers it, and only for a named target.
        const outlook = folderTrust[sessions.findIndex((s) => s.id === preflight[1])];
        const trust =
          target !== null &&
          supportsForkFeature(protocol, FOLDER_TRUST_FEATURE) &&
          outlook &&
          !state.noFolderTrust
            ? { folder_trust: outlook }
            : {};
        // Asked with permissions=1, a fork 86 host says whether the switch is refused: only the
        // Codex session without prompts, whose targets do not skip them, is.
        const session = sessions.find((s) => s.id === preflight[1])!;
        const downgrade =
          target !== null && checksDowngrade && query.get('permissions') === '1'
            ? {
                skip_downgrade_refused:
                  session.agent_type === 'codex' &&
                  session.skip_permissions &&
                  !accounts.find((account) => String(account.id) === target)
                    ?.skip_permissions_default,
              }
            : {};
        return Response.json({ ...answer, ...trust, ...downgrade });
      }
      const transcript = /^\/api\/sessions\/([^/?]+)\/transcript(?:\?(.*))?$/.exec(path);
      if (method === 'GET' && transcript) {
        transcriptReads.push(transcript[1]!);
        if (state.held) await state.held;
        return previewTranscriptReply(
          transcripts.get(transcript[1]!) ?? [],
          new URLSearchParams(transcript[2] ?? ''),
        );
      }
      const migrate = /^\/api\/sessions\/([^/]+)\/migrate$/.exec(path);
      if (method === 'POST' && migrate) {
        requests.push({ method, path, body });
        const session = sessions.find((s) => s.id === migrate[1])!;
        const expected = (body as { expected_preflight?: string }).expected_preflight;
        const answers = preflights.get(session.id)!;
        if (expected !== undefined && expected !== preflightOf(session.id).fingerprint) {
          return conflict();
        }
        if (expected !== undefined && current.get(session.id)! < answers.length - 1) {
          // The review held when it was read, but a background command started since.
          current.set(session.id, current.get(session.id)! + 1);
          return conflict();
        }
        return Response.json({
          ...session,
          account_id: (body as { account_id: number }).account_id,
        });
      }
      if (method !== 'GET') {
        requests.push({ method, path, body });
        throw new Error(`Migration preflight fixture sends no ${method} ${path}`);
      }
      return previewRequest(method, path, body);
    },
    socket: () => {
      throw new Error('Migration preflight fixture has no socket');
    },
    input: async () => undefined,
  });
  tokenStore.set('synthetic-only');
  selectProfile(profile.id);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  const labels = new Map(accounts.map((account) => [account.id, account.label]));
  createRoot(document.getElementById('root')!).render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <TooltipProvider delayDuration={0}>
          <nav className="w-72 bg-surface p-2">
            <ul>
              {sessions.map((session) => (
                <li key={session.id}>
                  <SessionRow
                    session={session}
                    activeSessionId={null}
                    accountLabel={labels}
                    onArchived={() => undefined}
                    ellipsis
                  />
                </li>
              ))}
            </ul>
          </nav>
          <Toaster />
        </TooltipProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return {
    sessions: sessions.map((session) => session.id),
    requests,
    preflightReads,
    preflightTargets,
    preflightPermissions,
    transcriptReads,
    parityReads,
    parityReadTimes,
    state,
    hold,
    warmParity,
    staleParity,
    setContinueMessage,
    allowSkip,
    failSettings,
    advance,
  };
}

function conflict() {
  return Response.json(
    {
      error: {
        code: 'migration_review_changed',
        message: 'What the migration would interrupt changed since it was reviewed',
      },
    },
    { status: 409 },
  );
}
