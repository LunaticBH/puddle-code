import { commandFlagArgs, peerAccessSchema, type Account, type PeerAccess } from '@puddle/shared';
import { ApiError } from '../../http/errors.js';
import type { Db } from '../db.js';

interface Row {
  id: number;
  profile_id: string;
  agent_type: string;
  label: string;
  config_dir: string;
  skip_permissions_default: number;
  logged_in: number;
  created_at: string;
  peer_access: string;
  peer_note: string | null;
}

function toAccount(r: Row): Account {
  return {
    id: r.id,
    profile_id: r.profile_id,
    agent_type: r.agent_type,
    label: r.label,
    config_dir: r.config_dir,
    skip_permissions_default: r.skip_permissions_default === 1,
    logged_in: r.logged_in === 1,
    created_at: r.created_at,
    // A value this build cannot read allows nothing (migration 062).
    peer_access: peerAccessSchema.safeParse(r.peer_access).data ?? 'off',
    peer_note: r.peer_note,
  };
}

export class AccountStore {
  /**
   * Notified when `setLoggedIn` actually changes the stored flag. The WS
   * gateway broadcasts it (protocol 15.1) so the accounts UI goes green the
   * moment a login verifies — the daemon only writes the flag AFTER the
   * adapter's own auth check answers, well after the login dialog has closed,
   * so without the push the badge sat stale until an unrelated refetch. One
   * consumer, wired once at boot; an EventEmitter would be ceremony for it.
   */
  onLoggedInChanged: ((account: Account) => void) | null = null;
  /** `peer_access` or `peer_note` written (peer agents X10): the account's peer grants rotate. */
  onPeerSettingsChanged?: (accountId: number) => void;

  constructor(private readonly db: Db) {}

  create(input: {
    profile_id: string;
    agent_type: string;
    label: string;
    config_dir: string;
    skip_permissions_default: boolean;
    /** Peer agents X7: the adapter's `peerAccessDefault`, else `full`. */
    peer_access?: PeerAccess;
  }): Account {
    try {
      // Without a stated access the column default (`full`) applies. Naming the
      // column only when given keeps this usable on historical test schemas.
      const peer = input.peer_access === undefined ? [] : [input.peer_access];
      const info = this.db
        .prepare(
          `INSERT INTO accounts (profile_id, agent_type, label, config_dir, skip_permissions_default, created_at${peer.length ? ', peer_access' : ''})
           VALUES (?, ?, ?, ?, ?, ?${peer.length ? ', ?' : ''})`,
        )
        .run(
          input.profile_id,
          input.agent_type,
          input.label,
          input.config_dir,
          input.skip_permissions_default ? 1 : 0,
          new Date().toISOString(),
          ...peer,
        );
      return this.get(Number(info.lastInsertRowid));
    } catch (e) {
      if (e instanceof Error && e.message.includes('UNIQUE')) {
        throw ApiError.conflict(
          'account_exists',
          `account '${input.label}' for ${input.agent_type} already exists in this profile`,
        );
      }
      throw e;
    }
  }

  /**
   * 409 when the label is already used for this agent in the profile — the
   * same refusal `create` gives, raised before any filesystem change so a
   * duplicate never touches the existing account's config dir.
   */
  assertLabelAvailable(profileId: string, agentType: string, label: string): void {
    const row = this.db
      .prepare(`SELECT 1 FROM accounts WHERE profile_id = ? AND agent_type = ? AND label = ?`)
      .get(profileId, agentType, label);
    if (row) {
      throw ApiError.conflict(
        'account_exists',
        `account '${label}' for ${agentType} already exists in this profile`,
      );
    }
  }

  list(profileId?: string): Account[] {
    const rows = (
      profileId === undefined
        ? this.db.prepare(`SELECT * FROM accounts ORDER BY id`).all()
        : this.db.prepare(`SELECT * FROM accounts WHERE profile_id = ? ORDER BY id`).all(profileId)
    ) as Row[];
    return rows.map(toAccount);
  }

  get(id: number): Account {
    const row = this.db.prepare(`SELECT * FROM accounts WHERE id = ?`).get(id) as Row | undefined;
    if (!row) throw ApiError.notFound('account', id);
    return toAccount(row);
  }

  commandFlags(profile: string, agent: string, accountId: number | null): string {
    if (accountId !== null) {
      const row = this.db
        .prepare(
          'SELECT command_flags AS flags FROM accounts WHERE id = ? AND profile_id = ? AND agent_type = ?',
        )
        .get(accountId, profile, agent) as { flags: string } | undefined;
      if (!row) throw ApiError.notFound('account', accountId);
      return row.flags;
    }
    const row = this.db
      .prepare('SELECT flags FROM agent_command_defaults WHERE profile_id = ? AND agent_type = ?')
      .get(profile, agent) as { flags: string } | undefined;
    return row?.flags ?? (agent === 'codex' ? '--disable tui_workspace' : '');
  }

  setCommandFlags(profile: string, agent: string, accountId: number | null, flags: string): void {
    if (accountId !== null) {
      const result = this.db
        .prepare(
          'UPDATE accounts SET command_flags = ? WHERE id = ? AND profile_id = ? AND agent_type = ?',
        )
        .run(flags, accountId, profile, agent);
      if (!result.changes) throw ApiError.notFound('account', accountId);
    } else {
      this.db
        .prepare(
          `INSERT INTO agent_command_defaults (profile_id, agent_type, flags) VALUES (?, ?, ?)
        ON CONFLICT(profile_id, agent_type) DO UPDATE SET flags = excluded.flags`,
        )
        .run(profile, agent, flags);
    }
  }

  commandArgs(account: Account): string[] {
    return [null, account.id].flatMap((scope) =>
      commandFlagArgs(this.commandFlags(account.profile_id, account.agent_type, scope)),
    );
  }

  /**
   * Whether the profile stored its own default flags for `agent`. Without a row
   * Codex gets the built-in default, which goes only to a runtime that takes
   * command flags (upstream merge plan 2.4).
   */
  storesCommandDefault(profile: string, agent: string): boolean {
    return (
      this.db
        .prepare('SELECT 1 FROM agent_command_defaults WHERE profile_id = ? AND agent_type = ?')
        .get(profile, agent) !== undefined
    );
  }

  /** Returns whether the stored flag changed (and the change was announced). */
  setLoggedIn(id: number, loggedIn: boolean): boolean {
    // The WHERE clause makes change detection atomic: a no-op write (same
    // flag, or an account deleted meanwhile) notifies nobody.
    const flag = loggedIn ? 1 : 0;
    const info = this.db
      .prepare(`UPDATE accounts SET logged_in = ? WHERE id = ? AND logged_in != ?`)
      .run(flag, id, flag);
    if (info.changes === 0) return false;
    this.onLoggedInChanged?.(this.get(id));
    return true;
  }

  setSkipPermissionsDefault(id: number, skip: boolean): Account {
    this.get(id); // 404 before a silent no-op UPDATE
    this.db
      .prepare(`UPDATE accounts SET skip_permissions_default = ? WHERE id = ?`)
      .run(skip ? 1 : 0, id);
    return this.get(id);
  }

  /**
   * The peer agent settings of an account (peer agents X7): what peers may do
   * with it and the owner's note, null or empty for none. Only the fields
   * given change. `onPeerSettingsChanged` is told synchronously after the
   * write, so peer grants of the account's chats are revoked before any await
   * (X10).
   */
  setPeerSettings(
    id: number,
    patch: { peer_access?: PeerAccess; peer_note?: string | null },
  ): Account {
    this.get(id); // 404 before a silent no-op UPDATE
    this.db.transaction(() => {
      if (patch.peer_access !== undefined)
        this.db
          .prepare(`UPDATE accounts SET peer_access = ? WHERE id = ?`)
          .run(patch.peer_access, id);
      if (patch.peer_note !== undefined)
        this.db
          .prepare(`UPDATE accounts SET peer_note = ? WHERE id = ?`)
          .run(patch.peer_note === '' ? null : patch.peer_note, id);
    })();
    this.onPeerSettingsChanged?.(id);
    return this.get(id);
  }

  /**
   * Rename the account's display label. Only the label moves — `config_dir`
   * stays put, so the agent keeps using the same on-disk config (and macOS
   * keychain OAuth, bound to that path, is untouched). The UNIQUE(profile_id,
   * agent_type, label) index makes a colliding rename a 409, not a silent clash.
   */
  setLabel(id: number, label: string): Account {
    this.get(id); // 404 before a silent no-op UPDATE
    try {
      this.db.prepare(`UPDATE accounts SET label = ? WHERE id = ?`).run(label, id);
    } catch (e) {
      if (e instanceof Error && e.message.includes('UNIQUE')) {
        throw ApiError.conflict(
          'account_exists',
          `an account named '${label}' already exists for this agent in this profile`,
        );
      }
      throw e;
    }
    return this.get(id);
  }
}
