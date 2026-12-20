import {
  artifactLinkOf,
  type Account,
  type ArtifactChatMode,
  type ArtifactChatRequest,
  type ArtifactFolderTrustRefusal,
  type ArtifactLink,
  type ArtifactLinkRefusal,
  type Session,
} from '@puddle/shared';
import { quoteCmdArgument, UnsafeCmdArgumentError } from '@puddle/shared/node/platform';
import type { AgentAdapter } from '../../agents/adapter.js';
import type { AdapterRegistry } from '../../agents/registry.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { ProjectStore } from '../../db/stores/projects.js';
import type { RepoStore } from '../../db/stores/repos.js';
import { ApiError } from '../../http/errors.js';
import { assertChatShared } from '../../worktrees/chat-project.js';
import type { WorktreeManager } from '../../worktrees/manager.js';
import { launchPrompt } from '../launch-prompt.js';
import { carryForLaunch, type FolderTrustSourceDeps } from '../migration/folder-trust-source.js';
import type { SessionService } from '../service.js';
import { checkArtifactFile, registeredWorktree } from './file.js';

/**
 * One artifact chat (artifacts and schedules A3, roadmap 3.3, SPEC §6): a new
 * interactive chat on a chosen account whose first message asks the agent to
 * publish, republish, update or save the live page of one artifact. Puddle
 * composes the message through the adapter's `artifactChatPrompt` hook and
 * never touches the artifact itself.
 *
 * The order is the roadmap's. Every refusal that needs no write comes first:
 * the worktree, the file and the link, the worktree's branch as the create
 * needs it, then the account and the hook, then the launch checks of
 * `SessionService.preflightLaunch` with `recordLogin` true, measuring the text
 * the create will send, and the create's free-space admission. Only then is
 * folder trust decided, and carried from the source account into
 * an idle target when it can be (D12). `create` runs its own checks again
 * before the session row exists. It reuses the sign-in answer, which is kept
 * 60 s. Nothing is retried, and a lost reply is the caller's to observe.
 */
export interface ArtifactChatDeps extends Omit<FolderTrustSourceDeps, 'accounts'> {
  projects: Pick<ProjectStore, 'get'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  repos: Pick<RepoStore, 'get'>;
  accounts: FolderTrustSourceDeps['accounts'] & { get(id: number): Account };
  adapters: Pick<AdapterRegistry, 'get'>;
  worktrees: Pick<WorktreeManager, 'listWorktrees'>;
  launch: Pick<SessionService, 'preflightLaunch' | 'create' | 'admitCreateStorage'>;
  platform?: NodeJS.Platform;
  /**
   * Windows only: whether the agent starts through cmd.exe on this host
   * (`startsThroughCmd`), which cannot carry `%`, `!` or `"` in its prompt.
   * Absent on POSIX, where nothing is refused for this.
   */
  throughCmd?: (adapter: AgentAdapter) => boolean;
}

const TITLES: Record<ArtifactChatMode, string> = {
  publish: 'Publish',
  republish: 'Republish',
  update: 'Update',
  'save-live': 'Save live page',
};

const LINK_MESSAGES: Record<ArtifactLinkRefusal, string> = {
  required: 'This action needs the artifact link',
  not_artifact: 'The link is not a claude.ai artifact link',
  claude_app: 'A Claude app artifact can only be republished',
  unexpected: 'Publish takes no link',
};

export async function startArtifactChat(
  deps: ArtifactChatDeps,
  projectId: string,
  request: ArtifactChatRequest,
): Promise<Session> {
  const platform = deps.platform ?? process.platform;
  const project = deps.projects.get(projectId);
  const repo = deps.repos.get(project.repo_id);

  // 1. The worktree, the file and the link.
  const worktree = await registeredWorktree(deps.worktrees, repo, request.worktree, platform);
  const file = await checkArtifactFile(worktree, request.file, platform);
  // Only the canonical address built from the id reaches the prompt: the
  // matcher checks the path, so the query and fragment may hold any text.
  const link = checkLink(request);
  // The refusals of the create's worktree step that need no write: the chat
  // lands in a chat project's own folder on its branch, or joins a worktree
  // that is on a branch.
  const chat = project.kind === 'chat';
  if (chat) assertChatShared(project.kind, repo.path, { join_worktree: worktree.path });
  if (worktree.branch === null)
    throw chat
      ? ApiError.conflict(
          'chat_folder_off_branch',
          'The chat folder is not on a branch, so a chat cannot start in it.',
        )
      : ApiError.badRequest('detached_worktree', 'that worktree is not on a branch');

  // 2. The account, its hook and the launch checks.
  const account = profileAccount(deps, request.account_id, project.profile_id);
  const adapter = deps.adapters.get(account.agent_type);
  const compose = adapter.artifactChatPrompt?.bind(adapter);
  if (!compose)
    throw ApiError.badRequest(
      'artifact_chat_unsupported',
      `${adapter.displayName} cannot publish artifacts from Puddle`,
    );
  const prompt = (label: string) =>
    compose({
      mode: request.mode,
      file,
      title: request.title,
      label,
      ...(link === undefined ? {} : { link: link.url }),
    });
  // What the create will send: a chat's first message alone, and in a code
  // project the same message after the concurrency note of a joined worktree.
  const launchText = (label: string) =>
    chat
      ? prompt(label)
      : launchPrompt(
          deps.profiles.getSettings(project.profile_id),
          repo.onboarding_notes,
          prompt(label),
          false,
        );
  assertCmdCarries(deps, adapter, launchText(account.label));
  const preflight = await deps.launch.preflightLaunch({
    profileId: project.profile_id,
    accountId: account.id,
    prompts: () => [launchText(account.label)],
    recordLogin: true,
  });
  if (!preflight.ok)
    throw new ApiError(preflight.status, preflight.code, preflight.message, preflight.details);

  // The create's free-space admission, the last refusal before the carry writes.
  await deps.launch.admitCreateStorage(repo.path);

  // Read again after these waits: the label may have changed.
  deps.projects.get(projectId);
  const target = profileAccount(deps, request.account_id, project.profile_id);
  assertCmdCarries(deps, adapter, launchText(target.label));

  // 3. Folder trust, decided and carried in one tick.
  const trust = carryForLaunch(deps, adapter, target, worktree.path);
  if (trust.state === 'no_source' || trust.state === 'busy')
    throw trustRefusal(trust.state, target.label);

  // 4 and 5. The first message and the ordinary create, exactly once.
  return deps.launch.create(
    {
      project_id: project.id,
      account_id: target.id,
      kind: 'agent',
      separate_branch: false,
      separate_worktree: false,
      // A chat project's chat lands in its folder as New chat does.
      ...(chat ? {} : { join_worktree: worktree.path }),
      title: `${TITLES[request.mode]}: ${request.title}`,
      prompt: prompt(target.label),
    },
    'interactive',
  );
}

/** The request's link as the matcher reads it, or undefined for publish. */
function checkLink(request: ArtifactChatRequest): ArtifactLink | undefined {
  const refuse = (reason: ArtifactLinkRefusal) =>
    new ApiError(400, 'invalid_artifact_link', LINK_MESSAGES[reason], { reason });
  if (request.mode === 'publish') {
    if (request.link !== undefined) throw refuse('unexpected');
    return undefined;
  }
  if (request.link === undefined) throw refuse('required');
  const link = artifactLinkOf(request.link);
  if (!link) throw refuse('not_artifact');
  if (link.kind === 'artifact' && request.mode !== 'republish') throw refuse('claude_app');
  return link;
}

/**
 * Refuses, before anything is written, a first message the agent's launch
 * could not carry because it starts through cmd.exe (`windows-spawn.ts`):
 * otherwise the spawn would fail after the session row exists. The fixed
 * prompt text holds none of these characters, so the title or the account
 * label does.
 */
function assertCmdCarries(deps: ArtifactChatDeps, adapter: AgentAdapter, prompt: string): void {
  if (!deps.throughCmd?.(adapter)) return;
  try {
    quoteCmdArgument(prompt);
  } catch (error) {
    if (!(error instanceof UnsafeCmdArgumentError)) throw error;
    throw ApiError.badRequest(
      'artifact_prompt_unsafe',
      `${adapter.displayName} starts through cmd.exe on this host, so the artifact title ` +
        `and the account label cannot contain ${error.reason}.`,
    );
  }
}

function profileAccount(deps: ArtifactChatDeps, id: number, profile: string): Account {
  const account = deps.accounts.get(id);
  if (account.profile_id !== profile)
    throw ApiError.badRequest(
      'foreign_account',
      'the account does not belong to this project’s profile',
    );
  return account;
}

function trustRefusal(reason: ArtifactFolderTrustRefusal, label: string): ApiError {
  const message =
    reason === 'no_source'
      ? `Open a chat in this project on ${label} once and answer the trust question.`
      : `Puddle cannot record folder trust for ${label} while it is in use. ` +
        `Answer the trust question in a chat on ${label}, or try again when it is idle.`;
  return ApiError.conflict('folder_trust_required', message, { reason });
}
