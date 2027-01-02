import type { AgentNativeTurn, AgentTurnContext } from '@puddle/shared';
import type { Account, AgentTurnSignal, AgentSignalRequest } from '@puddle/shared';
import type { AgentEffort, AgentLaunchOptions, AgentModel } from '@puddle/shared';
import type { ArtifactChatMode, PeerAskReason, PeerShell } from '@puddle/shared';
import type { SharedConfigCategory, SharedConfigItem, SharedConfigItemState } from '@puddle/shared';
import type { RuntimeByteAllowance } from '../runtime/resources/budget.js';
import type { TranscriptProjector } from '../sessions/transcript/pages.js';
import type { CachedReading } from './background-refresh.js';
import type { ComposerRules } from './interactive/input-gate.js';

export interface AgentUsage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  message_count: number;
}

/**
 * An account's usage totals (K18): its own records at the top level, and in
 * `shared` the records it reads that it or another account of its profile
 * wrote, where Puddle cannot tell which. `shared` is absent when the scan had
 * no attribution, and then every record the account reads is counted as its own.
 */
export interface AgentUsageSplit extends AgentUsage {
  shared?: AgentUsage;
}

/** Whose a record is, from one account's side: its own, another account's, or shared. */
export type UsageCredit = 'own' | 'other' | 'shared';

/** One runtime owner's life for a conversation: its account, and when it ran (ms). */
export interface AccountRun {
  account: number;
  from: number;
  /** Null while it runs. */
  until: number | null;
}

/**
 * How one transcript file's records are credited: all one way, or each by the
 * time the agent wrote it. `key` changes whenever the answer could, so a scan
 * keeps a file's totals while both the file and its key are unchanged.
 */
export type FileCredit =
  { whole: UsageCredit; key: string } | { at: (time: number | null) => UsageCredit; key: string };

/**
 * Puddle's record of which account ran each conversation, from one account's
 * side (K18, `agents/accounts/usage-attribution.ts`). `ref` is the conversation
 * a file holds, null when its name is none. `linked` says the account reaches
 * the file through a link into the profile's shared store.
 */
export interface UsageAttribution {
  file(ref: string | null, linked: boolean): FileCredit;
}

export interface SubscriptionUsageWindow {
  key: string;
  label: string;
  used_percentage: number;
  /** The agent's own reset phrasing ("Jul 20 at 4am"), shown verbatim. */
  resets: string | null;
  /** ISO time the probe that read this window ran, when the adapter records it. */
  captured_at?: string;
}

/**
 * The account's subscription windows as the daemon has them now, with how old
 * they are, and the background read a stale reading started (roadmap
 * responsiveness L2). `settled` resolves when the read in flight ends, and is
 * null when none is.
 */
export interface SubscriptionUsageRead {
  reading: CachedReading<SubscriptionUsageWindow[]>;
  settled: Promise<void> | null;
}

/** An agent's own connector listing, run only on request (SPEC §5, "Profile parity"). */
export interface ConnectorHooks {
  /** Where the owner adds connectors, since the agent CLI cannot. */
  manageUrl: string;
  /** Connector names the account's agent lists, or null when the listing failed. */
  list(account: Account): Promise<string[] | null>;
}

export interface LiveRateLimitWindow {
  key: string;
  used_percentage: number;
  /** ISO time the window resets, or null when the agent gave none. */
  resets_at: string | null;
}

/** What one task carry-over did (SPEC §5), with the undo for the files it created. */
export interface AccountStateCarry {
  /** Files written into the target account. */
  copied: number;
  /** Target files left as they were, being equal or at least as new. */
  kept: number;
  /**
   * Target files removed because the list no longer holds them: left there by
   * an earlier stint on that account, unchanged since, and deleted while the
   * session ran elsewhere. The rollback writes them back.
   */
  removed: number;
  /** Files or whole lists not carried because carrying them was not safe. */
  skipped: number;
  /** Removes only the files and folders this carry created, and writes back what it removed. */
  rollback(): void;
}

/**
 * What an account's agent recorded about trusting one folder (SPEC §5, "Folder
 * trust"): `accepted` for an acceptance that covers that folder under the
 * agent's own rule (for Claude Code, the folder or any folder above it),
 * `not_accepted` for a readable record without one, and `unreadable` for a
 * missing, oversized, corrupt or unexpectedly shaped record.
 */
export type FolderTrustRead = 'accepted' | 'not_accepted' | 'unreadable';

/** A launch choice a provider refused after launch (peer agents X4), as a peer code. */
export type AgentLaunchRefusal = 'effort_unsupported' | 'model_refused';

/** What one folder trust carry did. Only `carried` wrote anything. */
export type FolderTrustCarry =
  'carried' | 'already' | 'source_not_accepted' | 'source_unreadable' | 'target_unreadable';

/**
 * The agent's own "do you trust this folder" question, asked once per folder
 * and account (SPEC §5, "Folder trust"). The core never learns where or how the
 * answer is stored. It decides whether the target account may be busy, and
 * checks that both folders are Puddle's, before it calls `carry`.
 */
export interface FolderTrustHooks {
  /** A bounded read of the one recorded answer for `folder`. Writes nothing. */
  read(account: Pick<Account, 'config_dir'>, folder: string): FolderTrustRead;
  /**
   * `read` with a size cap (memory and history M16a): a record over `maxBytes`
   * is 'too_large' and is not read. Writes nothing. Absent → the core cannot
   * read this agent's answer within a cap and says it could not check.
   */
  readWithin?(
    account: Pick<Account, 'config_dir'>,
    folder: string,
    maxBytes: number,
  ): FolderTrustRead | 'too_large';
  /**
   * Records the source's nearest acceptance covering `folder` in the target,
   * under the source's own key, changing nothing else. Never creates the target's file
   * and writes nothing unless the source accepted and the target is readable.
   */
  carry(
    source: Pick<Account, 'config_dir'>,
    target: Pick<Account, 'config_dir'>,
    folder: string,
  ): FolderTrustCarry;
  /**
   * Whether a headless launch asks the question too. Absent → it does, so the
   * core checks every launch. False → only interactive launches ask, and a
   * headless huddle spawn needs no recorded answer (artifacts and schedules A5).
   */
  asksHeadless?: boolean;
}

/**
 * Usage windows and limits that apply to one model family only (K19). A family
 * is an opaque word the adapter gives: the core only compares them, so it
 * learns no model, window or limit text. Every answer may be null, which the
 * core reads as "applies to every model": an unknown window key counts for
 * every session, and a model or limit text the adapter cannot place leaves
 * every window counting, as for an agent without this hook.
 */
export interface UsageScopes {
  /** The family of a model name, an alias or the family's own name, or null. */
  modelFamily(model: string): string | null;
  /** The family one usage window applies to, or null for a window of every model. */
  windowFamily(key: string): string | null;
  /** The family a usage limit's text names, or null for a limit of the whole account. */
  limitFamily(text: string): string | null;
  /** The family's name for people ("Fable"). */
  familyLabel(family: string): string;
}

export interface LiveRateLimits {
  /** ISO time the agent last wrote the report, not when it last heard from its API. */
  captured_at: string;
  windows: LiveRateLimitWindow[];
}

export interface LiveUsage {
  /** ISO timestamp of the most recent capture. */
  captured_at: string;
  /** Current conversation's context-window fill, 0..100, or null pre-turn. */
  context_used_percentage: number | null;
  /** Session cost in USD (≈0 for subscription accounts — unmetered). */
  total_cost_usd: number | null;
  model: string | null;
}

export interface LaunchOpts {
  worktreePath: string;
  /** Puddle session uuid (adapters with presetSessionId reuse it as the agent's id). */
  sessionId: string;
  /** First prompt, already including any onboarding preamble. */
  prompt?: string;
  commandArgs?: string[];
  /**
   * Daemon only, never read by an adapter: how many leading `commandArgs` are
   * the built-in Codex default, which an older runtime goes without (upstream
   * merge plan 2.4).
   */
  builtinCommandArgs?: number;
  skipPermissions: boolean;
  /**
   * The account's config dir, for adapters that pass per-launch files the
   * daemon wrote there (Claude's `--settings`). Absent from older callers.
   */
  configDir?: string;
  /**
   * The session's model and effort (chat mode C28), passed as launch arguments
   * on launch and resume. Null or absent leaves the agent's own default.
   */
  model?: AgentModel | null;
  effort?: AgentEffort | null;
  /**
   * The native conversation id for a fresh interactive launch, when it is not
   * `sessionId` (K22): a new id for a placement whose conversation could
   * neither resume nor start again under its own id. Only adapters with
   * `unstartedConversation` read it. Absent → `sessionId`.
   */
  nativeSessionId?: string;
}

export interface StatusPatterns {
  /** Optional rendered-footer fallback; native lifecycle signals remain authoritative. */
  screen?: { waitingInput: RegExp[]; busy: RegExp[] };
  waitingInput: RegExp[];
  busy?: RegExp[];
  /** Usage-limit text in the PTY output. A match only marks the session, since model output can print it. */
  limitReached?: RegExp[];
  /**
   * Usage-limit errors in a native `turn_failed` signal. The runtime owner
   * records a match as hook evidence of a limit, which automatic continuation
   * may act on. Absent: failed turns are never classified.
   */
  limitFailure?: RegExp[];
}

export interface SessionRefContext {
  /** Puddle session identity; distinct from the agent-native ref. */
  sessionId: string;
  worktreePath: string;
  /** When the puddle session row was created. */
  createdAt: string;
  /**
   * When the linked native conversation was created, when its catalogue
   * metadata records that independently from the later placement row.
   */
  nativeCreatedAt?: string;
  /** Agent-native refs already owned by another session or present before launch. */
  excludeRefs?: ReadonlySet<string>;
  /**
   * The refs the launch's own pre-spawn snapshot held (`existingSessionRefs`,
   * kept as an independent runtime's private `prior_refs`), when it recorded
   * one (K23). Only a ref outside it can be the conversation that launch
   * created. Absent when the launch kept none or its record cannot be read.
   */
  priorRefs?: ReadonlySet<string>;
}

/** Storage inspection may yield so large agent histories never block puddled. */
export type StorageLookup<T> = T | Promise<T>;

/** Normalised, credential-free metadata returned by a native store scan. */
export interface NativeConversation {
  /** Discovery hint only; exact worker ownership must be checked again at launch. */
  background?: boolean;
  ref: string;
  cwd: string;
  title: string | null;
  parentRef?: string | null;
  createdAt: string | null;
  updatedAt: string | null;
  lastPromptAt?: string;
}

export interface ConversationDiscoveryHooks {
  /** Store roots whose metadata changes should schedule a debounced scan. */
  watchRoots(account: Account): string[];
  /** Full top-level saved catalogue; bounded metadata/startup windows only, never full transcripts. */
  discover(account: Account): Promise<NativeConversation[]>;
}

export interface LifecycleLaunchResource {
  /** Wait for the installed hook/plugin to bind its own native identity. */
  awaitSessionStart?: boolean;
  /** Optional adapter-owned terminal driver for structured execution. */
  binary?: string;
  /** Optional exact message/reply control; never infer replies from PTY quietness. */
  control?: AgentControl;
  /** Replacement CLI arguments (for example Codex's `--remote` transport). */
  args: string[];
  /**
   * Variables for the terminal driver only, over every other layer (the
   * Windows headless driver's per-launch token, kept out of its argv).
   */
  env?: Record<string, string>;
  /** Sidecar process roots included in runtime port/process ownership. */
  sidecarPids?: number[];
  /** Internal bridge ports excluded from the user-facing port catalogue. */
  hiddenPorts?: number[];
  /**
   * This launch installed hooks that report permission prompts (`prompt_*`
   * signals). Without it the owner ignores them and cannot say whether a prompt
   * is open (roadmap chat-mode C22).
   */
  promptEvents?: boolean;
  /** Explicit session stop; ordinary viewer teardown must not stop a native-owned worker. */
  stop?(): Promise<void>;
  dispose(): void | Promise<void>;
}

export interface AgentControl {
  /** Exact native turn observations are delivered through reportNativeTurn. */
  readonly nativeTurnEvents?: boolean;
  readonly ready: boolean;
  /**
   * The agent waits at its prompt, for the owner's idle read after a start
   * with no prompt (peer agents X50). `ready` when absent. Never used to admit
   * an ask.
   */
  readonly readyAtPrompt?: boolean;
  ask(
    prompt: string,
    signal: AbortSignal,
    outputSchema?: Record<string, unknown>,
    context?: AgentTurnContext,
  ): Promise<string>;
  signal?(event: AgentTurnSignal): 'working' | 'waiting_input' | undefined;
  lifecycle?(ref: string | undefined, ended: boolean): void;
  /** Free human input reached the agent terminal: it ends a pending automated ask. */
  input?(): void;
  /**
   * The owner approved the open permission dialog through `answer-prompt`
   * (peer agents X29). True when a native turn is running, so the key answers
   * the dialog inside it and a pending ask stays open until that turn's own
   * end. False when no native turn runs: the key is then composer input and
   * the caller treats it as `input`.
   */
  answeredPrompt?(): boolean;
}

/**
 * Why exact lifecycle delivery was lost (peer agents X36): the terminal's
 * connection closed before disposal, a lifecycle signal could not be delivered,
 * the launch's control channel failed to start, or an adapter that names no
 * reason. Owner-private, never on the wire.
 */
export type LifecycleUnavailableReason =
  'client_closed' | 'signal_failed' | 'start_failed' | 'unspecified';

/**
 * The owner's agent screen, for a control that writes a key only after it has
 * seen the screen (peer agents X41, D32). The text is the last 32 visible rows
 * as plain text. The revision is the screen's accepted-output count, null while
 * a native switch freezes the screen: a later different value means output
 * arrived after the capture. No timer runs behind it.
 */
export interface AgentScreen {
  /**
   * Reads the revision and then the text, so a recheck sees any output in between.
   * The text is the last 32 visible rows as drawn: each row on its own line, never
   * a soft-wrapped row joined onto the one above (peer agents X49).
   */
  capture(): Promise<{ text: string; revision: number | null }>;
  /** The current revision, read with no await. */
  revision(): number | null;
  /**
   * Called once per output chunk of the agent, after the status detector has
   * read it, never on a timer. Returns its removal, which is true only when the
   * listener was still kept: false once removed, after close, or when it was
   * added after close and so never kept.
   */
  onOutput(listener: () => void): () => boolean;
}

export interface LifecycleLaunchContext {
  /**
   * The agent screen, given to interactive launches only (peer agents X41).
   * An adapter that does not read it behaves as before.
   */
  screen?: AgentScreen;
  /** A saved native copy has released its writer while its parent remains bound. */
  detachedFork?: {
    directory: string;
    fresh?: boolean;
    ready(parent: string, child: string, kind: 'fork' | 'fresh'): void;
  };
  /** Trusted in-process lifecycle delivery, preserving native frame order. */
  receiveSignal?(signal: AgentSignalRequest): boolean;
  reportNativeTurn?(event: AgentNativeTurn): void;
  reportNativeTurnGap?(agentSessionRef: string, nativeTurnId: string): void;
  /** Puddle-owned bridge buffers share the runtime owner's managed allowance. */
  bufferAllowance?: RuntimeByteAllowance;
  /**
   * Exact lifecycle delivery became unavailable; never claim a successful native
   * sync. The reason is kept privately by the owner (peer agents X36).
   */
  reportLifecycleUnavailable?(reason?: LifecycleUnavailableReason): void;
  /**
   * The control turned ready with no lifecycle or status signal to say so, as
   * the Codex control does when its launch turn ends (X36). The owner republishes.
   */
  reportControlReady?(): void;
  /** Live execution needs isolation configuration, not mutable application account metadata. */
  account: Pick<Account, 'config_dir'>;
  opts: LaunchOpts;
  args: string[];
  signalUrl: string;
  signalNonce: string;
  /** Exact resume identity, never a catalogue guess. */
  resumeRef?: string;
  /** Captured session environment; the adapter's own isolation still wins. */
  env?: Record<string, string>;
  /** Write only to this stable runtime's main terminal. */
  writeInput?(data: string): void;
  /** Exact native identity/status from a structured execution resource. */
  bindConversation?(ref: string): Promise<void>;
  reportStatus?(state: 'working' | 'waiting_input'): void;
}

export interface ConversationShareHooks {
  /**
   * Directory under the account's config dir that CONTAINS the per-conversation
   * store dirs (e.g. `<config>/projects`). The canonical store's symlinks are
   * placed here, one per store-key.
   */
  storeParent(account: Account): string;
  /**
   * The store dir holding `<ref>`'s conversation under this account, or null.
   * Found by following the filesystem (so it resolves a post-adoption symlink
   * too); the caller distinguishes real from symlink via lstat. The store-key
   * is the basename of the returned path.
   */
  locateStoreDir(ref: string, account: Account): string | null;
  /**
   * The session's own files, split by ownership: `inStore` paths live INSIDE
   * the (canonical) store dir and are shared across accounts; `perAccount`
   * paths are ancillary state kept under each account's config dir (todos etc.)
   * and exist once per account.
   */
  sessionFiles(
    ref: string,
    storeDir: string,
    account: Account,
  ): { inStore: string[]; perAccount: string[] };
  /**
   * Optional name for an incoming entry that collides with `name` while two
   * store dirs are merged and must be kept beside the canonical one. `tag` is
   * the account label made safe for a file name, already unique when the core
   * retries. Return null to use the default (`MEMORY.<tag>.md`, `memory.<tag>`).
   * An adapter whose catalogue reads every file of some pattern as a
   * conversation returns a name outside that pattern here.
   */
  conflictName?(name: string, tag: string, isFile: boolean): string | null;
}

/**
 * Kinds of shared agent config, how one item compares with an account's copy
 * and one item's result (SPEC §5, "Shared profile config"). The wire schemas
 * in `@puddle/shared` are the definition. Names and states only, never file
 * content.
 */
export type { SharedConfigCategory, SharedConfigItem } from '@puddle/shared';
export type SharedItemState = SharedConfigItemState;

export interface SharedConfigReport {
  items: SharedConfigItem[];
}

/**
 * The digests an owner reviewed before an adopt or reset (fork protocol 50).
 * null means that side had no file. A side left undefined is not checked.
 */
export interface SharedItemExpectation {
  account?: string | null;
  shared?: string | null;
}

/** What the core knows about the account when it asks for an apply. */
export interface SharedApplyContext {
  /**
   * The core's answer to whether nothing runs in the account, given on every
   * apply (startup, account creation, the routes, turning the setting on and
   * the pre-launch step alike). It is false while any live runtime owner is
   * bound to the account, the launching session's own included, while a
   * session row on it is in a live status, and while an agent process Puddle
   * itself started there (a login check, a usage probe) still runs. Only the
   * pre-launch step leaves out one thing: the launching session's own row. An
   * adapter defers a write that a running agent could race until an apply
   * where this is true.
   */
  accountIdle: boolean;
}

/** What the core passes to the per-launch hook of the pre-launch step. */
export interface SharedLaunchContext {
  /** The Puddle session about to launch. */
  sessionId: string;
  /** The directory the agent starts in, or for a new session its repository. */
  launchDir: string;
  /** The (profile, agent) shared folder, or null while the setting is off. */
  sharedDir: string | null;
  /** The canonical conversation store root of the (profile, agent). */
  storeRoot: string;
  /** The profile's transcript retention floor, in days. */
  retentionDays: number;
}

/**
 * Shared profile config hooks. The core owns when they run, the mutex and the
 * owned-directory checks. The adapter owns which files make up its config.
 * Both directories are already checked to lie inside the profiles tree.
 */
export interface SharedConfigHooks {
  /**
   * The categories `compare` covers, so the parity check can tell an empty
   * category from one the agent does not compare yet. Absent → the categories
   * that appear in a report.
   */
  readonly categories?: readonly SharedConfigCategory[];
  /** Writes the initial shared files and folders once, never replacing one that exists. */
  seed(sharedDir: string): void;
  /**
   * Brings the account's copies up to date with the shared folder. A copy
   * changed in the account is left alone and reported, never overwritten.
   */
  apply(
    account: Pick<Account, 'config_dir'>,
    sharedDir: string,
    context?: SharedApplyContext,
  ): SharedConfigReport;
  /**
   * The same comparison as `apply`, writing nothing. Never name a hook
   * `inspect`: test and assertion formatters call a method of that name on any
   * object they print, with their own arguments.
   */
  compare(account: Pick<Account, 'config_dir'>, sharedDir: string): SharedConfigReport;
  /**
   * Throws `SharedConfigInvalid` (`accounts/shared-keys.ts`) when the shared
   * folder holds something an apply would refuse, such as a settings overlay
   * with a key Puddle keeps for itself, so the apply route can answer 400
   * before anything is written. Reads only. Optional: without it every shared
   * folder is accepted.
   */
  check?(sharedDir: string): void;
  /**
   * "Make this the shared version": copies the account's item into the shared
   * folder and records it in that account's ledger. Null when the adapter has
   * no such item. Throws `SharedItemRefusal` when the account has no copy,
   * either side is something Puddle will not touch, a side no longer holds
   * the digest in `expected`, or a side changed while it was being replaced.
   */
  adopt(
    account: Pick<Account, 'config_dir'>,
    sharedDir: string,
    category: SharedConfigCategory,
    name: string,
    expected?: SharedItemExpectation,
  ): SharedConfigItem | null;
  /**
   * "Use shared": replaces the account's item with the shared version, even a
   * local change, and records it. Null and refusals as for `adopt`.
   */
  reset(
    account: Pick<Account, 'config_dir'>,
    sharedDir: string,
    category: SharedConfigCategory,
    name: string,
    expected?: SharedItemExpectation,
  ): SharedConfigItem | null;
  /**
   * Writes the per-launch files for one session before its launch is
   * dispatched, or removes them when `sharedDir` is null. Runs at every
   * launch and resume of the account, whether the setting is on or off.
   * Optional: without it a launch carries nothing extra.
   */
  launchSettings?(account: Pick<Account, 'config_dir'>, launch: SharedLaunchContext): Promise<void>;
  /**
   * Removes stale per-launch files of sessions `keep` rejects, whether the
   * setting is on or off, and returns how many went. Runs at startup. A file
   * written moments ago is spared, since its session row may not exist yet.
   * Optional: pairs with `launchSettings`.
   */
  collectLaunchSettings?(
    account: Pick<Account, 'config_dir'>,
    keep: (sessionId: string) => boolean,
  ): number;
}

/** A configured stdio MCP server: its executable and arguments, never its environment. */
export interface McpServerCommand {
  command: string;
  args: string[];
}

/**
 * One adapter per coding agent (SPEC §5). ALL agent-specific behaviour —
 * flags, env vars, session-file locations, status regexes — lives in the
 * adapter; core session logic stays agent-agnostic.
 */
/**
 * Chat transcript reading (roadmap chat-mode 3.2). The core pages the file
 * through `sessions/transcript/` and never parses agent records itself.
 */
export interface ChatTranscriptHooks extends TranscriptProjector {
  /**
   * The transcript of conversation `ref` in this account folder, found without
   * blocking. Null only when it is positively not there: a passing fault of
   * the file system rejects, so the history index never takes it for a
   * missing transcript.
   */
  locate(ref: string, account: Pick<Account, 'config_dir'>): Promise<string | null>;
  /**
   * The file name the transcript of `ref` must still have once its links are
   * resolved, so a transcript name linked to another file is refused.
   */
  transcriptName(ref: string): string;
  /**
   * The label of a conflict copy a store merge kept beside the transcript of
   * `ref` (the counterpart of `ConversationShareHooks.conflictName`), or null
   * when `name` is not one. Names only: the copy is never opened.
   */
  conflictCopyLabel(name: string, ref: string): string | null;
  /** The file of subagent `agentId` beside a transcript, or null for an unsafe id. */
  subagentPath(transcriptPath: string, agentId: string): string | null;
  /**
   * The file name subagent `agentId`'s file must still have once its links
   * are resolved (chat-mode C18), as `transcriptName` is for the transcript.
   * Null for an unsafe id.
   */
  subagentName(agentId: string): string | null;
}

/** The open prompt an answer must find on screen (roadmap chat-mode C24). */
export interface PromptAnswerTarget {
  toolName: string;
  /** The prompt hook's screen-checkable text: the command, first path, URL or pattern. */
  fingerprint: string;
  /** The session's worktree, for a path the dialog shows relative to it. */
  cwd: string;
}

/**
 * The key to type into the dialog, or why nothing may be typed: no dialog at
 * the bottom of the screen, a dialog that is not provably this prompt, or
 * nothing on screen or in the prompt that can be checked.
 */
export type PromptAnswer =
  { keys: string } | { refused: 'not_on_screen' | 'other_dialog' | 'unchecked' };

/** One file of a chat project seed: a relative path with `/` separators, and its text. */
export interface ChatProjectSeedFile {
  path: string;
  content: string;
}

/** One file of a continue seed: a relative path with `/` separators, and its whole text. */
export interface ContinueSeedFile {
  readonly path: string;
  readonly text: string;
}

/**
 * What an agent gives a continued chat project (memory and history C6). Fixed
 * text only: nothing in it comes from a chat, so the hook takes no argument.
 */
export interface ContinueSeed {
  /** The continued project's whole `CLAUDE.md`, written by prepare (M16a). */
  readonly instructions: string;
  /** Files the history worker writes, `history/CONTINUE.md` first. At most 8, 64 KiB each. */
  readonly files: readonly ContinueSeedFile[];
  /**
   * The edits the seed's own rules are meant to pre-approve, for the dialog's
   * line: a file path, or a folder path ending in `/` for every file under it.
   */
  readonly editPaths: readonly string[];
  /** `continueSeedDigest` over the three fields above. */
  readonly digest: string;
}

/**
 * What an artifact chat's first message is about (artifacts and schedules A3).
 * Every value was checked by the core first: `file` is a regular HTML or
 * Markdown file inside the worktree, `/` separated and relative to it, and
 * `link` an artifact link, absent for `publish`.
 */
export interface ArtifactChatPromptInput {
  readonly mode: ArtifactChatMode;
  readonly file: string;
  /** The artifact's title as the index names it. */
  readonly title: string;
  /** The label of the account the chat runs on, which the index records. */
  readonly label: string;
  readonly link?: string;
}

/** Where one project's auto memory can be on disk (memory and history M18a). */
export interface MemoryPlacesInput {
  /** `repos.path` of the project's repository. */
  readonly repoPath: string;
  /** `paths.profilesDir`. Every place must lie under its real path. */
  readonly profilesDir: string;
  /** `paths.profileSharedDir(profile, adapter.id)`, which may not exist. */
  readonly sharedDir: string;
  /** The profile's `sharedAgentConfig` now. */
  readonly sharedConfigOn: boolean;
  /** `paths.profileSessionsDir(profile, adapter.id)`, which may not exist. */
  readonly storeRoot: string;
  /** This agent's accounts of the profile, in `AccountStore.list` order. */
  readonly accounts: readonly Pick<Account, 'id' | 'config_dir'>[];
  /**
   * The distinct folders live processes of this agent were launched in, at
   * most 32. The hook tells for each whether its key is the project's.
   */
  readonly liveFolders: readonly string[];
  /** Ends the work on `liveFolders` (the request's 2 second clock). */
  readonly signal: AbortSignal;
  /** The host's by default. */
  readonly platform?: NodeJS.Platform;
}

/** Whether a live folder's key is the project's: `unknown` when it could not be told. */
export type MemoryLiveKey = 'same' | 'other' | 'unknown';

export type MemoryPlaceKind = 'shared' | 'store' | 'account';

export interface MemoryPlace {
  readonly kind: MemoryPlaceKind;
  /** The account for `account`, else null. */
  readonly accountId: number | null;
  /** The folder as built from the input. */
  readonly dir: string;
  /** Its real path, checked under the real profiles folder. */
  readonly real: string;
  /** True only for `shared` while shared config is on. */
  readonly namedByPuddle: boolean;
  /** Every account whose own candidate resolved to this folder. Empty for `shared` and `store`. */
  readonly accountIds: readonly number[];
}

export type MemoryUnavailableReason =
  'hashed' | 'bare' | 'no_main_worktree' | 'git_failed' | 'repository_missing';

export type MemoryPlaces =
  | {
      readonly state: 'found';
      /** Internal: feeds the place id. Never on the wire, in a log or in an error. */
      readonly key: string;
      readonly places: readonly MemoryPlace[];
      /** Folders that exist but failed the guard. */
      readonly refused: number;
      /** One answer per `liveFolders` entry, in the same order. */
      readonly liveKeys: readonly MemoryLiveKey[];
    }
  | { readonly state: 'unavailable'; readonly reason: MemoryUnavailableReason };

/** What a login screen shows, from `AgentAdapter.loginScreen` (K21). */
export type LoginVerdict = 'signed_in' | 'refused' | 'pending';

/** Why a conversation cannot resume, from `AgentAdapter.unstartedConversation` (K22). */
export type UnstartedConversation = 'empty' | 'absent';

/**
 * The states of one account's history skill copy (SPEC §5, "History skill").
 * An apply run returns one for the daemon log and tests. An inspection
 * returns the one the owner's report shows (M14b puts these on the wire).
 */
export const HISTORY_SKILL_STATES = [
  'installed',
  'off',
  'install_due',
  'removal_due',
  'edited',
  'owner_skill',
  'link_refused',
  'blocked',
  'ledger_unreadable',
  'foreign',
  'failed',
] as const;
export type HistorySkillState = (typeof HISTORY_SKILL_STATES)[number];
/** Whether the profile's shared folder also holds a skill of that name. */
export type HistorySkillSharedCheck = 'off' | 'clear' | 'conflict' | 'failed';

export interface HistorySkillContext {
  /** True: read only. No write, no recovery, no rename. The report (S16). */
  readonly inspect: boolean;
  /**
   * The agent's shared config folder while the profile's sharedAgentConfig
   * is on, for the shared check. Null otherwise, and always null when
   * inspect is false.
   */
  readonly sharedDir: string | null;
  /**
   * True only for the run just before a launch: every rename is tried once,
   * with no pause (contract T23). Always false when inspect is true.
   */
  readonly beforeLaunch: boolean;
}

export interface HistorySkillOutcome {
  readonly state: HistorySkillState;
  /** 'off' unless inspect is true and sharedDir is set. */
  readonly shared: HistorySkillSharedCheck;
  /** For the daemon log only, when state is 'failed'. Never sent to a client. Names a path at most. */
  readonly logDetail: string | null;
}

/**
 * The states of an agent's peer instruction file (peer agents X19), for the
 * daemon log and tests only, never on the wire. `owner_file`: a file Puddle
 * did not write holds the name, and it is never changed.
 */
export const PEER_INSTRUCTIONS_STATES = [
  'installed',
  'off',
  'install_due',
  'removal_due',
  'edited',
  'owner_file',
  'ledger_unreadable',
  'failed',
] as const;
export type PeerInstructionsState = (typeof PEER_INSTRUCTIONS_STATES)[number];

export interface PeerInstructionsOutcome {
  readonly state: PeerInstructionsState;
  /** For the daemon log only, when state is 'failed'. Names a path at most. */
  readonly logDetail: string | null;
}

/**
 * The place an agent reads the static peer guide (peer agents X18). `skill`:
 * a skill folder under `root` that `reconcile` installs, updates or removes,
 * with the history skill's outcome shapes. `instructions`: one file, `file`,
 * that `reconcile` creates only when absent and removes only while it matches
 * its ledger (Codex's `AGENTS.md`, X19). Without `reconcile` the core installs
 * nothing for it. `argv` is reserved: the core installs nothing for it.
 */
export type PeerGuidanceTarget =
  | {
      readonly kind: 'skill';
      readonly root: string;
      reconcile(enabled: boolean, context?: HistorySkillContext): Promise<HistorySkillOutcome>;
    }
  | {
      readonly kind: 'instructions';
      readonly file: string;
      reconcile?(enabled: boolean, context?: HistorySkillContext): Promise<PeerInstructionsOutcome>;
    }
  | { readonly kind: 'argv' };

export interface AgentAdapter {
  /** Can leave the source bound while opening a released native fork in another placement. */
  detachedForks?: boolean;
  /** Supports exact automated turns through its lifecycle resource. */
  scriptedTurns?: boolean;
  /**
   * The CLI version and run on which an interactive chat of this agent,
   * launched with no launch prompt, answered its first exact ask (peer agents
   * X40, roadmap D35). Present: an interactive peer child starts with no
   * launch prompt and its folder note goes only in the child header (X37).
   * Absent: an interactive peer child keeps the profile's concurrency note as
   * its launch prompt, so its control waits for that turn before the first
   * ask. Headless peer children never get the note. Set only from a real run.
   */
  promptlessAsk?: string;
  /**
   * The plain-text composer rules this agent's interactive control checks its
   * paste and Enter against (peer agents X43, roadmap D32). Declared here for
   * the runtime capability that names the agents whose owner gates input (X45).
   * Absent: the control writes the paste and a blind Enter, as before.
   */
  composerScreen?: ComposerRules;
  /**
   * The `peer_access` a new account of this agent starts with (peer agents
   * X7). Absent → `full`. `off` for an agent whose terms on peer use have not
   * been read (roadmap D11, open question 4). The owner may change it per account.
   */
  peerAccessDefault?: 'off';
  /**
   * The shell this agent runs commands in on Windows, when it is known (peer
   * agents X27). The live guide prints only that command form there. Absent:
   * the guide prints the POSIX, PowerShell and cmd forms. POSIX hosts always
   * get the POSIX form.
   */
  windowsCommandShell?: PeerShell;
  /**
   * The longest peer wait for this agent's chats, in seconds, from 1 to 50
   * (roadmap 3.6, XF8). Absent: 50. Set only below a confirmed shell tool time
   * limit less 10 seconds.
   */
  peerWaitCapSeconds?: number;
  /**
   * This agent's own texts an exact turn may end with, each mapped to the
   * reason a failed peer ask reports (peer agents X38, D31). Exact equality
   * only. The provider-neutral texts are in `turn-errors.ts` and need no entry.
   * A text the provider sends is never listed: it reads as `other`.
   */
  turnFailureReasons?: Readonly<Record<string, PeerAskReason>>;
  /**
   * Which launch choice a failed turn's end text refused (peer agents X4,
   * roadmap 3.10 step 5): the provider's own refusal of the chosen effort or
   * model, recognised by this adapter, or null. A failed peer ask reports the
   * code in place of `turn_failed`, never the text. Absent: never recognised.
   */
  launchRefusal?(error: string): AgentLaunchRefusal | null;
  id: string;
  displayName: string;
  /** Executable name resolved on PATH. */
  binary: string;
  /** Recognise this agent's foreground executable/entry point; transient icon and completion observation only. */
  matchesProcess?(command: string): boolean;
  capabilities: {
    resume: boolean;
    presetSessionId: boolean;
    skipPermissions: boolean;
    migratableSessions: boolean;
  };
  /** Config-dir isolation env for a puddle-managed account. */
  env(account: Pick<Account, 'config_dir'>): Record<string, string>;
  /**
   * Variables taken out of the agent's own environment (K22), after every
   * layer has been applied: the daemon's and the owner's environment, captured
   * shell values and command overrides. For inherited variables that would
   * sign the agent in past its account (a key or credential path every account
   * would share) or make its TUI refuse to run. Every Windows spelling goes.
   * A name ending in `*` takes out every variable with that prefix (K23):
   * case-insensitively on Windows, exactly on POSIX. Disjoint from `env()`'s keys. The login terminal drops them too. A
   * session's extra shells keep them. Absent → nothing is taken out.
   */
  unsetEnv?: readonly string[];
  /**
   * Variables for a launch with nobody present (artifacts and schedules A7):
   * a chat a huddle spawned, until its owner types into it or resumes it.
   * Session launches put them into the launch command's env, below `env()`.
   * The names must be disjoint from `unsetEnv`, prefix entries included, or
   * the owner would take them out again. Absent → nothing is added.
   */
  unattendedEnv?(): Record<string, string>;
  /** Provider-owned executable helper sources copied once into an independent runtime. */
  runtimeAssets?(): Readonly<Record<string, string>>;
  /**
   * Records the agent's one-time skip-permissions acceptance in the account's
   * config dir. Called only when the user opens the profile skip-permissions
   * gate in the UI (SPEC §11) — that confirmation is the human consent. For
   * Claude Code this is the dangerous-mode disclaimer, which otherwise silently
   * downgrades `--dangerously-skip-permissions` to normal prompts in a
   * non-interactive PTY. Absent → the agent has no such acceptance gate.
   */
  acceptSkipPermissions?(account: Account): void;
  /**
   * Why this agent cannot resume a conversation that ran without permission
   * prompts with the prompts back on, or null when it can (K25). SessionService
   * asks only when a resume of an existing conversation would turn
   * skip-permissions off (the profile gate or the account opt-in closed), and
   * refuses that resume with this text (409 `skip_downgrade_unsupported`)
   * before anything is stopped, written or launched. For an agent whose resume
   * restores the permissions its conversation saved, such as Codex 0.154+.
   * Absent → the resume continues with prompts on and says so.
   */
  promptsRestoreRefusal?(account: Pick<Account, 'config_dir'>): Promise<string | null>;
  /**
   * One-off seeding of a freshly created (empty) config dir, before any
   * login or session runs — e.g. marking the agent's first-run onboarding
   * complete so it never hijacks a puddle session with its setup wizard.
   */
  prepareConfigDir?(configDir: string): void;
  /**
   * Whether the account still holds the conversation `ref` resumes. Checked
   * before spawning a resume so a missing conversation is a clean 409, not
   * an agent process dying on launch.
   */
  hasConversation?(ref: string, account: Account): StorageLookup<boolean>;
  /**
   * Whether the conversation `ref` is one the agent cannot resume, and how it
   * may start again (K22). An interactive Resume then starts a fresh
   * conversation (`LaunchOpts.nativeSessionId`) in the same placement and
   * records `session_ref_restarted`:
   * - `empty`: a saved conversation holds the id but nothing the agent can
   *   resume, and the agent refuses the id as taken (a Gemini CLI 0.73.0 chat
   *   that was never prompted). The fresh conversation gets a new id.
   * - `absent`: nothing the agent saved holds the id, so it cannot resume it
   *   but takes the id for a fresh conversation (a launch that failed or was
   *   quit before the agent saved anything, or a deleted chat). The fresh
   *   conversation keeps the id.
   * Null whenever it cannot be sure. Absent → never.
   */
  unstartedConversation?(
    ref: string,
    worktreePath: string,
    account: Account,
  ): Promise<UnstartedConversation | null>;
  /**
   * Imports a pre-existing config dir by COPYING it into the puddle-owned
   * `configDir` (already created, empty) — the source is read once and never
   * touched again. Implementations also apply their prepareConfigDir seeding.
   */
  importConfigDir?(sourceDir: string, configDir: string): Promise<void>;
  /**
   * The folder this agent usually keeps its config in, shown as the add
   * dialog's example of an existing folder to import (K22, fork 84). Sent only
   * with importConfigDir: an agent that imports nothing offers no folder.
   */
  importExample?: string;
  /**
   * Present when the agent keeps one sign-in for the whole computer user
   * outside its config dir (K23: Antigravity keeps it in the OS credential
   * store, shared with its desktop app). The host then holds at most one
   * account of this agent across every profile: `POST /api/accounts` refuses
   * another with 409 `single_account` and this note, and `GET /api/agents`
   * sends the note so the add dialog says it before the owner names one
   * (fork 85). One line of plain words, no control characters.
   */
  singleAccountPerHost?: { readonly note: string };
  /**
   * The adapter arrived after runtime releases began listing the providers
   * their owners can launch (K23). Only a selected release whose
   * `RUNTIME_AGENT_CAPABILITIES.json` lists this id launches it: an older
   * owner has no such adapter and would fail after the launch intent was
   * written. Refused with 409 `agent_runtime_unsupported` before anything is
   * written. Adapters every release has leave it unset.
   */
  runtimeProviderListed?: true;
  /**
   * The adapter offers the history search skill. Only an adapter that sets
   * this can make a runtime eligible for a history grant (SPEC §2).
   */
  declaresHistorySkill?: true;
  /**
   * Installs, updates or removes the agent's history skill copy in the
   * account's Puddle-owned config folder, or with context.inspect only reads
   * it (SPEC §5, "History skill"). The core calls it only after
   * assertPuddleOwnedConfigDir, under the account's history-skill lock, with
   * the profile's historySkill value. Never called for an adapter without it.
   */
  reconcileHistorySkill?(
    account: Account,
    enabled: boolean,
    context?: HistorySkillContext,
  ): Promise<HistorySkillOutcome>;
  /**
   * Where this agent reads the static peer guide (peer agents X18, roadmap
   * 3.13, SPEC §5 "Peer skill"). Absent or null: the agent gets no installed
   * guide. Only `skill` is installed today: the core checks that `root` lies
   * inside the account's Puddle-owned config folder, then calls `reconcile`
   * under the account's skills lock with whether the profile's `peerControl`
   * is on and the account may call (`full` or `call_only`).
   */
  peerGuidanceTarget?(account: Account): PeerGuidanceTarget | null;
  /**
   * Asks the agent whether the account is currently authenticated (e.g. after
   * an import, where credentials may be keychain-bound and not travel with
   * the copied files). Never surfaces credential material — a boolean only.
   * Also consulted before create/resume: a stale logged-in flag otherwise
   * lets the agent's own login screen hijack the session (and its preset id).
   * Resolves only with an answer the agent gave (K21 review). A check that
   * could not run or whose answer could not be read (a timeout, a signal, a
   * missing binary, unreadable output) rejects with an error whose message
   * holds no command output: callers then leave the stored flag alone, and
   * the launch guard refuses without clearing it.
   */
  checkLoggedIn?(account: Account): Promise<boolean>;
  /**
   * K23 review: `checkLoggedIn` asks a CLI that reads the OS credential store,
   * which on Linux or macOS may show a keyring unlock or access prompt on the
   * host's desktop. The checks nobody started there (the boot sweep and
   * Settings' background re-check) skip such an adapter and leave the flag as
   * it is. A launch, a login and an import still check. Windows' credential
   * store shows no prompt, so every check runs there.
   */
  loginCheckKeyring?: true;
  /**
   * Like `checkLoggedIn`, but asks about the account's own subscription login
   * only, ignoring API credentials the daemon's environment may carry (SPEC §5,
   * "Profile parity"). Used by the parity check and continue target selection,
   * never to refuse a launch: an owner who runs on an API key is logged out by
   * this check and still launches. Absent → those callers use `checkLoggedIn`.
   * Resolves only with an answer the agent gave. A check that could not run or
   * whose answer could not be read throws an error whose message holds no
   * command output, so callers report it as failed rather than logged out.
   */
  checkSubscriptionLogin?(account: Account): Promise<boolean>;
  /**
   * Agent-native refs already present for this working directory. Adapters that
   * mint their own ids expose this snapshot so a new launch cannot mistake an
   * older conversation for the one it just created.
   */
  existingSessionRefs?(worktreePath: string, account: Account): StorageLookup<ReadonlySet<string>>;
  /**
   * The refs a resume recovery may choose between in this working directory,
   * when they are fewer than `existingSessionRefs` lists (K23 review: an
   * Antigravity launch snapshot holds every id the account has, while a resume
   * counts only those its workspace cache does not name for another folder
   * alone). Absent → recovery counts `existingSessionRefs`.
   */
  resumeCandidates?(worktreePath: string, account: Account): StorageLookup<ReadonlySet<string>>;
  /**
   * K23 review: the agent names no conversation through a lifecycle channel, so
   * only its launch snapshot tells a new conversation apart (Antigravity until
   * K24's hooks). On the independent backend the core then captures the ref
   * itself: in a bounded window after each fresh launch, serialised per account
   * and folder, and again after a typed line and on status changes. It never
   * claims a ref another unresolved placement of the account in that folder
   * could have opened (its own snapshot unreadable or lacking the ref).
   */
  refsBySnapshot?: true;
  /**
   * Recovers the conversation ref for a worktree when the recorded one
   * matches nothing, is duplicated, or does not belong to this puddle session.
   * `context.createdAt` lets minted-id adapters recover the conversation born
   * for this session instead of guessing the newest conversation in the cwd.
   */
  discoverSessionRef?(
    worktreePath: string,
    account: Account,
    context?: SessionRefContext,
  ): StorageLookup<string | null>;
  /**
   * Whether `ref` belongs to this puddle session, not merely whether the agent
   * can read it. Minted-id adapters validate cwd + creation time here so a
   * stale but real conversation cannot silently replace another session.
   */
  sessionRefMatches?(
    ref: string,
    context: SessionRefContext,
    account: Account,
  ): StorageLookup<boolean>;
  /**
   * The agent's own human-readable session name for conversation `ref` — for
   * Claude Code, the transcript's agent-name / ai-title, i.e. what its resume
   * picker shows. Null when the agent has not named the session yet. Read-only
   * and credential-free; the daemon uses it as the default display name before
   * any user rename (SPEC §4).
   */
  sessionTitle?(ref: string, account: Account): string | null;
  /** Bounded, exact-conversation last assistant reply for an attention preview. */
  notificationOutput?(ref: string, account: Account): Promise<string | null>;
  /**
   * The agent's own transcript as chat entries (roadmap chat-mode). Not named
   * `inspect`, because the test formatter calls methods of that name. Absent →
   * the session has no chat view.
   */
  chatTranscript?: ChatTranscriptHooks;
  /**
   * The key that answers the permission dialog on `screen` (the agent PTY's
   * visible text), checked against the prompt its hooks reported (roadmap
   * chat-mode C24). The runtime owner types it only when this returns keys,
   * and never offers a "don't ask again" option. Absent → prompts are answered
   * in the terminal only.
   */
  promptAnswer?(
    screen: string,
    target: PromptAnswerTarget,
    choice: 'approve' | 'deny',
  ): PromptAnswer;
  /**
   * Files a new chat project starts with (roadmap chat-mode C31): for Claude
   * Code, its assistant output style and the project settings that select it.
   * The core checks every path before the folder exists and writes each file
   * with an exclusive create inside the new folder only, never in an account
   * folder. Absent → the agent adds nothing to chat projects.
   */
  chatProjectSeed?(): readonly ChatProjectSeedFile[];
  /**
   * The fixed text a continued chat project starts with (memory and history
   * C6): its instructions file, the files the history worker writes into it,
   * and the edits its permission seed is meant to allow. Called on the daemon's
   * thread. It reads no file and no environment and takes no argument, so no
   * chat text can reach it. Absent → the agent offers no "Continue this chat".
   */
  continueSeed?(): ContinueSeed;
  /**
   * The first message of a chat that publishes, republishes, updates or saves
   * the live page of one artifact (artifacts and schedules A3, roadmap 3.3).
   * Called on the daemon's thread with checked values. It reads no file and
   * no environment. Absent → the agent offers no artifact chats, and the route
   * refuses with 400 `artifact_chat_unsupported`.
   */
  artifactChatPrompt?(input: ArtifactChatPromptInput): string;
  /**
   * The folders that hold a project's auto memory now (memory and history
   * M18a). Lists only folders that exist, never creates one, and checks each
   * lies under the real profiles folder with no link on the way
   * (`realMemoryFolder`). Also tells, for each live folder, whether its key is
   * the project's. Absent → the agent has no memory view.
   */
  memoryPlaces?(input: MemoryPlacesInput): Promise<MemoryPlaces>;
  /**
   * When the agent last recorded real work for conversation `ref` — for
   * Claude Code, the transcript's mtime (a cached stat). Distinct from PTY
   * activity: a wedged TUI can redraw forever without ever writing its
   * transcript. Null when unknown; the daemon uses it to compute the advisory
   * `stale_running` flag (SPEC §4) and never interrupts an agent over it.
   */
  sessionActivityAt?(ref: string, account: Account): Date | null;
  /**
   * Token usage the agent recorded for this account, summed from its own
   * on-disk history. Best-effort and non-authoritative (not billing data);
   * null when the agent keeps no readable record. With `attribution` (K18)
   * each record is counted only for the account that ran its conversation
   * then, and records Puddle cannot place go to `shared`.
   */
  usageStats?(
    account: Account,
    attribution?: UsageAttribution,
  ): StorageLookup<AgentUsageSplit | null>;
  /**
   * The most recent live-session usage the agent emitted (context-window
   * fill, cost). Credential-free; null when nothing has been captured yet.
   */
  liveUsage?(account: Account): LiveUsage | null;
  /**
   * Subscription rate-limit windows (the `/usage` view), asked of the agent's
   * own CLI — credential-free, fetched for any logged-in account. Fails safe
   * to null (missing binary, timeout, unrecognised output).
   */
  subscriptionUsage?(account: Account): Promise<SubscriptionUsageWindow[] | null>;
  /**
   * The same windows without waiting (roadmap responsiveness L2): what the
   * adapter last read, at once. With `refresh`, a stale reading starts one
   * background read, shared with `subscriptionUsage`, so an account never has
   * two at a time. The caller passes `refresh` only after the transcript
   * retention floor is on disk (SPEC §5). Absent → the agent shows no windows
   * in the usage reply.
   */
  readSubscriptionUsage?(account: Account, options: { refresh: boolean }): SubscriptionUsageRead;
  /**
   * Drops what the adapter keeps for the account (windows, reads in flight),
   * when the account is deleted or its login changes. A read that ends later
   * is discarded.
   */
  clearAccountCaches?(account: Account): void;
  /**
   * The subscription rate-limit windows from the agent's own last live report
   * (for Claude Code, the status line payload), read from disk without
   * starting a process. Credential-free; null when no usable report exists.
   */
  liveRateLimits?(account: Account): LiveRateLimits | null;
  /**
   * Which of those windows, and which usage limits, apply to one model only
   * (K19). Absent → every window and every limit applies to every model.
   */
  usageScopes?: UsageScopes;
  /**
   * Idempotent config-dir upkeep run once per account at boot — brings older
   * accounts up to date with setup that newer versions seed at create time
   * (e.g. the live-usage status line). Must never overwrite user data.
   */
  reconcileConfigDir?(account: Account): void;
  /**
   * Raises the account's own transcript retention to at least `days` and
   * leaves a higher value alone (SPEC §5). Every account of a profile reads one
   * shared conversation store, so the agent's cleanup in any account deletes
   * the shared copy. The core calls this after prepareConfigDir/importConfigDir
   * (before the store is linked in), after reconcileConfigDir at boot and when
   * the profile's floor changes, always after `assertPuddleOwnedConfigDir`.
   * Throws when the value cannot be confirmed on disk. Absent → the agent has
   * no transcript expiry to raise.
   */
  applyTranscriptRetention?(account: Pick<Account, 'config_dir'>, days: number): void;
  /**
   * The account's effective transcript retention in days, read without
   * writing or following a link. Null when unset or unreadable.
   */
  transcriptRetentionDays?(account: Pick<Account, 'config_dir'>): number | null;
  /**
   * The agent's connector listing for the parity check (SPEC §5). Absent → the
   * agent has no connectors to compare.
   */
  connectors?: ConnectorHooks;
  launchArgs(opts: LaunchOpts): string[];
  resumeArgs(ref: string, opts: LaunchOpts): string[];
  /**
   * The model and effort catalogue for the pickers (`GET /api/agents`,
   * `launch_options`). Present only for agents whose launch and resume
   * arguments honour `LaunchOpts.model` and `effort`. Absent: no choice is
   * stored for this agent.
   */
  launchOptions?: AgentLaunchOptions;
  /**
   * `args` (the account's command flags) without the options that carry a
   * model or an effort this launch sets itself (upstream merge plan 4.1). The
   * stored flags are not changed. Absent: the flags pass as they are.
   */
  withoutLaunchOptionArgs?(
    args: readonly string[],
    set: { model: boolean; effort: boolean },
  ): string[];
  /**
   * Why `args` cannot be stored as this agent's command flags, beside the
   * shared managed list, or undefined. Absent: the shared list alone decides.
   */
  commandFlagIssue?(args: readonly string[]): string | undefined;
  loginArgs(): string[];
  /**
   * Guidance the login dialogue shows verbatim (protocol 13.1) — for a login
   * flow that is not self-evidently finishable, e.g. a full TUI that sits in
   * a REPL after sign-in and must be exited by hand.
   */
  loginHint?: string;
  /**
   * Where the login terminal runs (K22): an empty folder of this name inside
   * the account's config dir, which the login route creates (mode 0700 on
   * POSIX) after checking the dir is Puddle's, instead of Puddle's home. A
   * single path segment. `env` is added to the login terminal alone, for
   * example to trust that folder: never a user's project. Absent → the login
   * runs in Puddle's home.
   */
  loginFolder?: { readonly name: string; readonly env?: Readonly<Record<string, string>> };
  /**
   * Files the agent writes when a sign-in completes (K21, fork protocol 83).
   * While a login PTY runs, the login watch compares their size, modification
   * time and inode only, never their content, and asks `checkLoggedIn` again
   * only after one of them changed. Absent → the watch has no file evidence
   * and relies on the login screen and on the login ending. With no
   * `loginScreen` either (K23), login output since the last check counts as
   * the change, so `checkLoggedIn` runs after output at the same interval. A
   * positive answer without evidence is recorded but never ends the agent.
   */
  loginEvidence?(account: Pick<Account, 'config_dir'>): readonly string[];
  /**
   * `presence`: `checkLoggedIn` sees only that credential files exist, which
   * the agent may write before the sign-in is accepted. Such an account is
   * never reported signed in from presence alone during a login: that needs
   * `loginScreen` to say `signed_in` too. The boot check and Settings'
   * re-check may clear its flag but never set it. Absent → the check is the
   * agent's own verdict.
   */
  loginCheck?: 'presence';
  /**
   * Reads the login terminal's visible screen (K21): `signed_in` when it
   * shows the agent ready after a sign-in, `refused` for a known refusal,
   * `pending` otherwise. The text can hold sign-in addresses: it is kept in
   * memory for this call only, never logged, stored or sent.
   */
  loginScreen?(screen: string): LoginVerdict;
  /**
   * Agent-native session ref: echoes a preset id or discovers it post-launch.
   * Minted-id discovery runs behind the session-create response; returning the
   * puddle session id means "not visible yet" and is never stored as native.
   */
  resolveSessionRef(
    opts: LaunchOpts,
    account: Account,
    excludeRefs?: ReadonlySet<string>,
  ): Promise<string>;
  /** Matched against ANSI-stripped output (SPEC §5). */
  statusPatterns: StatusPatterns;
  /**
   * Shared conversation store hooks (Workstream S). Present only for agents
   * whose conversations live in per-conversation directories that can be
   * adopted into a per-profile canonical store and symlinked into every
   * account of the (profile, agent). Absent → the manager treats the agent as
   * non-shareable and does nothing. All paths returned are absolute.
   */
  conversationShare?: ConversationShareHooks;
  /**
   * Shared profile config hooks (SPEC §5). Absent → the agent has no shared
   * config and `ProfileSharedConfig` does nothing for its accounts.
   */
  sharedConfig?: SharedConfigHooks;
  /** Native conversation catalogue metadata and watch roots (SPEC §5). */
  conversationDiscovery?: ConversationDiscoveryHooks;
  /** The adapter has an exact lifecycle channel over the nonce-gated signal route. */
  lifecycleSignals?: boolean;
  /** Optional capability probe for hook/plugin channels. */
  checkLifecycleSupport?(account: Pick<Account, 'config_dir'>): Promise<boolean>;
  /** Optional launch capability required by an existing native execution owner. */
  resumeRuntimeProtocol?(
    ref: string,
    account: Account,
  ): Promise<{ major: number; minor: number } | null>;
  /** Per-runtime exact lifecycle transport (Codex app-server bridge). */
  prepareLifecycleLaunch?(context: LifecycleLaunchContext): Promise<LifecycleLaunchResource>;
  /** Structured execution with a readable transcript instead of a native TUI. */
  prepareHeadlessLaunch?(context: LifecycleLaunchContext): Promise<LifecycleLaunchResource>;
  /** Phase 7: move conversation state between accounts (same agent). */
  migrateSession?(ref: string, from: Account, to: Account, worktree: string): Promise<void>;
  /**
   * Task carry-over (SPEC §5): copies the per-account state of one native
   * conversation that the shared store does not hold (for Claude Code, the
   * session's task list) from the source account into the target. The
   * migration calls it after the source owner exited cleanly and before the
   * account changes, with both folders checked by `assertPuddleOwnedConfigDir`.
   * Never moves or deletes a source file, never overwrites a newer target file,
   * and removes a target file only as a proven stale leftover. Absent → nothing
   * per account travels with a migration.
   */
  carryAccountState?(
    ref: string,
    source: Pick<Account, 'config_dir'>,
    target: Pick<Account, 'config_dir'>,
  ): AccountStateCarry;
  /**
   * The agent's per-folder trust question (SPEC §5, "Folder trust"). A switch
   * carries the owner's own answer to the target account, and automatic
   * continue never picks an account that would ask. Absent → the agent asks
   * nothing per folder and account.
   */
  folderTrust?: FolderTrustHooks;
  /**
   * The stdio MCP servers this account would start in this worktree, read from
   * the agent's own configuration (SPEC §5). The migration preflight marks the
   * matching processes as MCP servers, which restart on the other account.
   * Absent → every descendant process is an ordinary process.
   */
  mcpServerCommands?(account: Account, worktree: string): Promise<McpServerCommand[]>;
  /**
   * Whether a process is the agent's own shell wrapper around a command it
   * runs (K15). The migration preflight leaves a wrapper out of the list
   * when the command it runs is listed below it, and shows a chain of
   * wrappers once, so each real command is one row. The fingerprint still
   * binds every row. Absent → every process is listed.
   */
  shellWrapper?(command: string): boolean;
  /** Phase 7: render the conversation as text for cross-agent hand-off. */
  exportTranscript?(ref: string, account: Account, worktree: string): Promise<string>;
}
