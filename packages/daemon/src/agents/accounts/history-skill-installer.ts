import type { Account } from '@puddle/shared';
import type { AccountStore } from '../../db/stores/accounts.js';
import type { ProfileStore } from '../../db/stores/profiles.js';
import type { KeyedMutex } from '../../git/mutex.js';
import { historySkillEnabled } from '../../history/skill-setting.js';
import type { PuddlePaths } from '../../paths.js';
import type {
  AgentAdapter,
  HistorySkillContext,
  HistorySkillSharedCheck,
  HistorySkillState,
  PeerInstructionsState,
} from '../adapter.js';
import type { AdapterRegistry } from '../registry.js';
import { assertPuddleOwnedConfigDir, isPathWithin } from './owned-dir.js';
import type { ProfileSharedConfig } from './shared-config.js';

export interface HistorySkillInstallerDeps {
  accounts: Pick<AccountStore, 'get' | 'list'>;
  adapters: Pick<AdapterRegistry, 'has' | 'get'>;
  profiles: Pick<ProfileStore, 'getSettings'>;
  paths: Pick<PuddlePaths, 'profilesDir' | 'profileSharedDir'>;
  sharedConfig: Pick<ProfileSharedConfig, 'isEnabled'>;
  mutex: KeyedMutex;
  /** console.warn by default. */
  log?: (line: string) => void;
}

export interface AccountSkillInstallerDeps extends HistorySkillInstallerDeps {
  /** The skills each run reconciles, in this order. */
  skills: readonly AccountSkill[];
}

/** A skill folder's states, or an instruction file's (peer agents X19). Never on the wire. */
export type AccountSkillState = HistorySkillState | PeerInstructionsState;

type SkillHook = (
  enabled: boolean,
  context?: HistorySkillContext,
) => Promise<{ readonly state: AccountSkillState; readonly logDetail: string | null }>;

/**
 * One Puddle skill the installer keeps in Puddle-owned accounts (SPEC §5,
 * "History skill" and "Peer skill"). Agent-neutral: the adapter supplies the
 * hook. Every skill of a run shares the account's one lock, since an agent may
 * keep one ledger and one staging folder for all of them.
 */
export interface AccountSkill {
  /** For the daemon log: `account N: <label> not updated: ...`. */
  readonly label: string;
  /** Whether the adapter offers this skill at all. */
  offered(adapter: AgentAdapter): boolean;
  /** Read inside the lock from the stored rows. A failed read is off. */
  enabled(profiles: Pick<ProfileStore, 'getSettings'>, account: Account): boolean;
  /** The adapter's hook for this account, or null for nothing to do. Throws to refuse. */
  hook(adapter: AgentAdapter, account: Account): SkillHook | null;
  /**
   * Settled states that leave the skill uninstalled while it is on, logged as
   * `account N: <label> not installed: <state>` once per change of state, for
   * a skill with no report of its own. Absent: only a failure is logged.
   */
  readonly reportSettled?: readonly AccountSkillState[];
}

/** The past-chat search skill (M13), on the profile's `historySkill`. */
export const HISTORY_ACCOUNT_SKILL: AccountSkill = Object.freeze({
  label: 'history skill',
  offered: (adapter: AgentAdapter) => adapter.reconcileHistorySkill !== undefined,
  enabled: (profiles: Pick<ProfileStore, 'getSettings'>, account: Account) =>
    historySkillEnabled(profiles, account.profile_id),
  hook: (adapter: AgentAdapter, account: Account): SkillHook | null => {
    const reconcile = adapter.reconcileHistorySkill;
    if (!reconcile) return null;
    return (enabled, context) => reconcile.call(adapter, account, enabled, context);
  },
});

/**
 * The peer skill (peer agents X18), through `peerGuidanceTarget`: on when the
 * profile's `peerControl` is on and the account may call (`full` or
 * `call_only`). A `skill` target is installed only when its root lies inside
 * the account's config folder, and an `instructions` target with a writer
 * (Codex's `AGENTS.md`, X19) only when its file does. An `argv` target, an
 * `instructions` target with no writer, or none, installs nothing and logs
 * nothing. It has no report, so a settled state that keeps it out while it is
 * on is logged once (X18 review): an older shared-config link at
 * `puddle-peers` (`link_refused`) and an owner's own `AGENTS.md`
 * (`owner_file`) among them.
 */
export const PEER_ACCOUNT_SKILL: AccountSkill = Object.freeze({
  label: 'peer skill',
  reportSettled: Object.freeze([
    'link_refused',
    'blocked',
    'owner_skill',
    'owner_file',
    'ledger_unreadable',
  ] as const),
  offered: (adapter: AgentAdapter) => adapter.peerGuidanceTarget !== undefined,
  enabled: (profiles: Pick<ProfileStore, 'getSettings'>, account: Account) => {
    if (account.peer_access !== 'full' && account.peer_access !== 'call_only') return false;
    try {
      return profiles.getSettings(account.profile_id)?.peerControl === true;
    } catch {
      return false;
    }
  },
  hook: (adapter: AgentAdapter, account: Account): SkillHook | null => {
    const target = adapter.peerGuidanceTarget?.(account) ?? null;
    if (target === null || target.kind === 'argv') return null;
    if (target.kind === 'instructions') {
      const reconcile = target.reconcile;
      if (reconcile === undefined) return null;
      if (!isPathWithin(account.config_dir, target.file))
        throw new Error(`refusing ${target.file}: outside the account's config folder`);
      return (enabled, context) => reconcile.call(target, enabled, context);
    }
    if (!isPathWithin(account.config_dir, target.root))
      throw new Error(`refusing ${target.root}: outside the account's config folder`);
    return (enabled, context) => target.reconcile(enabled, context);
  },
});

/** One profile's history skill, read only, for the report (M14b). */
export interface HistorySkillProfileInspection {
  enabled: boolean;
  accounts: { account: Account; state: HistorySkillState }[];
  shared: HistorySkillSharedCheck;
  /**
   * True when the read stopped at `limit` with an account with the hook still
   * unread. An account deleted during the read gives no result but still
   * counts toward the limit, so fewer results than `limit` can come back.
   */
  limited: boolean;
}

/** An inspection asked for while the profile is being deleted. */
export class HistorySkillEndingError extends Error {
  constructor(profileId: string) {
    super(`profile ${profileId} is being deleted`);
    this.name = 'HistorySkillEndingError';
  }
}

type HistoryAdapter = AgentAdapter & Required<Pick<AgentAdapter, 'reconcileHistorySkill'>>;

/**
 * Puddle's skills in each Puddle-owned account (SPEC §5, "History skill" and
 * "Peer skill"), each through its descriptor's adapter hook. Agent-neutral:
 * an adapter that offers none costs nothing. One lock per account for every
 * skill, and the settings and the account row are read inside it, so the
 * values stored last decide. Every write is behind assertPuddleOwnedConfigDir.
 *
 * It runs only when the owner causes it: account creation and import, the
 * boot reconcile batch, before a launch, a changed `historySkill` or
 * `peerControl` in the settings PATCH and a changed `peer_access`. It adds no pause participant and no shutdown step: every
 * caller already runs inside an admission the update pause and shutdown
 * drain (the boot batch on `upkeep`, the routes inside host request
 * admission, the pre-launch step inside session operations).
 */
export class AccountSkillInstaller {
  private readonly ending = new Map<string, number>();
  private readonly runs = new Map<string, Set<Promise<unknown>>>();
  /** `<account id>:<label>` to the settled state logged last, for `reportSettled`. */
  private readonly reported = new Map<string, { profileId: string; mark: string }>();
  private readonly log: (line: string) => void;

  constructor(private readonly deps: AccountSkillInstallerDeps) {
    this.log = deps.log ?? ((line) => console.warn(line));
  }

  /** The apply run for one account. Never throws and never rejects. */
  async account(account: Account, options?: { beforeLaunch?: boolean }): Promise<void> {
    try {
      const adapter = this.adapterOf(account);
      if (!adapter || this.ending.has(account.profile_id)) return;
      const skills = this.offered(adapter);
      if (skills.length === 0) return;
      const beforeLaunch = options?.beforeLaunch === true;
      const run = this.deps.mutex.run(this.key(account.id), () =>
        this.apply(account, adapter, skills, beforeLaunch),
      );
      this.track(account.profile_id, run);
      await run;
    } catch {
      // A run never fails its caller: a launch, a route or the boot batch.
    }
  }

  /** A changed setting: each account with a skill, one after the other, in list order. */
  async profileChanged(profileId: string): Promise<void> {
    for (const account of this.deps.accounts.list(profileId)) {
      const adapter = this.adapterOf(account);
      if (adapter && this.offered(adapter).length > 0) await this.account(account);
    }
  }

  /**
   * The report's read (S16) of the history skill only: writes nothing, logs
   * nothing and keeps nothing.
   * One account at a time under its lock, at most `limit` accounts with the
   * hook. Rejects with HistorySkillEndingError while the profile is ending.
   */
  async inspectProfile(
    profileId: string,
    options?: { limit?: number },
  ): Promise<HistorySkillProfileInspection> {
    const limit = options?.limit;
    if (limit !== undefined && !(Number.isInteger(limit) && limit > 0))
      throw new TypeError('limit must be a positive integer');
    if (this.ending.has(profileId)) throw new HistorySkillEndingError(profileId);
    const enabled = historySkillEnabled(this.deps.profiles, profileId);
    const accounts: HistorySkillProfileInspection['accounts'] = [];
    let shared: HistorySkillSharedCheck | null = null;
    let inspected = 0;
    let limited = false;
    for (const listed of this.deps.accounts.list(profileId)) {
      const adapter = this.historyAdapterOf(listed);
      if (!adapter) continue;
      if (limit !== undefined && inspected >= limit) {
        limited = true;
        break;
      }
      inspected += 1;
      if (this.ending.has(profileId)) throw new HistorySkillEndingError(profileId);
      const run = this.deps.mutex.run(this.key(listed.id), () =>
        this.inspectOne(listed, adapter, enabled),
      );
      this.track(profileId, run);
      const result = await run;
      if (!result) continue;
      accounts.push({ account: result.account, state: result.state });
      if (shared === null && result.shared !== null) shared = result.shared;
    }
    return { enabled, accounts, shared: shared ?? 'off', limited };
  }

  /** Resolves once a run already holding or waiting for the account's lock has finished. */
  settled(accountId: number): Promise<void> {
    return this.deps.mutex.run(this.key(accountId), async () => {});
  }

  /**
   * Profile deletion: refuses new runs and inspections of the profile, waits
   * for those already tracked, and returns the release.
   */
  async endProfile(profileId: string): Promise<() => void> {
    this.ending.set(profileId, (this.ending.get(profileId) ?? 0) + 1);
    await Promise.allSettled([...(this.runs.get(profileId) ?? [])]);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      for (const [key, entry] of this.reported)
        if (entry.profileId === profileId) this.reported.delete(key);
      const left = (this.ending.get(profileId) ?? 1) - 1;
      if (left <= 0) this.ending.delete(profileId);
      else this.ending.set(profileId, left);
    };
  }

  /** One lock per account for every skill: they share the ledger and the staging folder. */
  private key(accountId: number): string {
    return `skills:${accountId}`;
  }

  private adapterOf(account: Account): AgentAdapter | null {
    try {
      if (!this.deps.adapters.has(account.agent_type)) return null;
      return this.deps.adapters.get(account.agent_type);
    } catch {
      return null;
    }
  }

  private historyAdapterOf(account: Account): HistoryAdapter | null {
    if (!this.deps.skills.includes(HISTORY_ACCOUNT_SKILL)) return null;
    const adapter = this.adapterOf(account);
    return adapter?.reconcileHistorySkill ? (adapter as HistoryAdapter) : null;
  }

  private offered(adapter: AgentAdapter): AccountSkill[] {
    return this.deps.skills.filter((skill) => {
      try {
        return skill.offered(adapter);
      } catch {
        return false;
      }
    });
  }

  private track(profileId: string, run: Promise<unknown>): void {
    let set = this.runs.get(profileId);
    if (!set) {
      set = new Set();
      this.runs.set(profileId, set);
    }
    set.add(run);
    const forget = () => {
      const current = this.runs.get(profileId);
      if (!current) return;
      current.delete(run);
      if (current.size === 0) this.runs.delete(profileId);
    };
    run.then(forget, forget);
  }

  /** The row as stored now, or null when it was deleted or its id reused. */
  private current(account: Account): Account | null {
    let fresh: Account;
    try {
      fresh = this.deps.accounts.get(account.id);
    } catch {
      return null;
    }
    if (fresh.created_at !== account.created_at) return null;
    return this.ending.has(fresh.profile_id) ? null : fresh;
  }

  private async apply(
    listed: Account,
    adapter: AgentAdapter,
    skills: readonly AccountSkill[],
    beforeLaunch: boolean,
  ): Promise<void> {
    const account = this.current(listed);
    if (!account) return;
    try {
      assertPuddleOwnedConfigDir(this.deps.paths, account.config_dir);
    } catch (error) {
      for (const skill of skills)
        this.log(`account ${account.id}: ${skill.label} not updated: ${messageOf(error)}`);
      return;
    }
    // One skill's failure never stops the next.
    for (const skill of skills) await this.applyOne(account, adapter, skill, beforeLaunch);
  }

  private async applyOne(
    account: Account,
    adapter: AgentAdapter,
    skill: AccountSkill,
    beforeLaunch: boolean,
  ): Promise<void> {
    const failed = (detail: string) =>
      this.log(`account ${account.id}: ${skill.label} not updated: ${detail}`);
    let outcome: Awaited<ReturnType<SkillHook>>;
    let enabled: boolean;
    try {
      enabled = skill.enabled(this.deps.profiles, account);
      const hook = skill.hook(adapter, account);
      if (hook === null) return;
      outcome = await hook(enabled, { inspect: false, sharedDir: null, beforeLaunch });
    } catch (error) {
      failed(messageOf(error));
      return;
    }
    // Only a failure is logged at every run, so a copy the owner keeps edited
    // writes no line at every launch.
    if (outcome.state === 'failed') failed(outcome.logDetail ?? 'unknown error');
    this.reportSettled(account, skill, enabled, outcome.state);
  }

  /** One line per change into a `reportSettled` state while the skill is on. */
  private reportSettled(
    account: Account,
    skill: AccountSkill,
    enabled: boolean,
    state: AccountSkillState,
  ): void {
    if (!skill.reportSettled) return;
    const key = `${account.id}:${skill.label}`;
    if (!enabled || !skill.reportSettled.includes(state)) {
      this.reported.delete(key);
      return;
    }
    const mark = `${account.created_at}:${state}`;
    if (this.reported.get(key)?.mark === mark) return;
    this.reported.set(key, { profileId: account.profile_id, mark });
    this.log(`account ${account.id}: ${skill.label} not installed: ${state}`);
  }

  private async inspectOne(
    listed: Account,
    adapter: HistoryAdapter,
    enabled: boolean,
  ): Promise<{
    account: Account;
    state: HistorySkillState;
    shared: HistorySkillSharedCheck | null;
  } | null> {
    const account = this.current(listed);
    if (!account) return null;
    try {
      assertPuddleOwnedConfigDir(this.deps.paths, account.config_dir);
    } catch {
      return { account, state: 'foreign', shared: null };
    }
    let sharedDir: string | null = null;
    try {
      if (this.deps.sharedConfig.isEnabled(account.profile_id))
        sharedDir = this.deps.paths.profileSharedDir(account.profile_id, adapter.id);
    } catch {
      sharedDir = null;
    }
    try {
      const outcome = await adapter.reconcileHistorySkill(account, enabled, {
        inspect: true,
        sharedDir,
        beforeLaunch: false,
      });
      return { account, state: outcome.state, shared: outcome.shared };
    } catch {
      return { account, state: 'failed', shared: null };
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * The history skill's installer (M13): the shared installer with the history
 * skill alone unless told otherwise. The daemon builds it with both skills.
 */
export class HistorySkillInstaller extends AccountSkillInstaller {
  constructor(deps: HistorySkillInstallerDeps & { skills?: readonly AccountSkill[] }) {
    super({ ...deps, skills: deps.skills ?? [HISTORY_ACCOUNT_SKILL] });
  }
}
