import type { HostShutdownOwner, Session, SessionKind } from '@puddle/shared';
import { blockerNote, huddleNote } from './copy';

/** One live session as the Shut down dialog names it. */
export interface ShutdownRow {
  id: string;
  name: string;
  project: string | null;
  kind: SessionKind;
  /** A short note after the name: a huddle's lifecycle, or why it is left running. */
  note: string | null;
}

export interface ShutdownInventory {
  /** Agents running or starting: stopping them loses the unfinished turn. */
  workingAgents: ShutdownRow[];
  /** Terminals with a foreground agent: that agent is not restored on resume. */
  workingTerminals: ShutdownRow[];
  /** Every other live session of the current profile. */
  running: ShutdownRow[];
  /** Live sessions of other profiles, grouped by profile name. A local lease is host-wide. */
  others: { profile: string; rows: ShutdownRow[] }[];
  /** Any live terminal: its commands end and are not restarted. */
  terminals: boolean;
  empty: boolean;
}

/** What the dialog knows of names before and after the review, from the window's caches. */
export interface InventoryNames {
  currentProfile: string | null;
  /** A cached session's display name, by id. */
  session(id: string): string | null;
  project(id: string): { name: string; profile: string } | null;
  profile(id: string): string | null;
}

const LIVE = new Set(['starting', 'running', 'waiting_input']);
/** Shown for a project or profile this window has not cached. */
const OTHER_PROFILES = 'Other profiles';

interface Entry {
  row: ShutdownRow;
  profile: string | null;
  working: boolean;
}

function group(entries: Entry[], names: InventoryNames): ShutdownInventory {
  const inventory: ShutdownInventory = {
    workingAgents: [],
    workingTerminals: [],
    running: [],
    others: [],
    terminals: false,
    empty: entries.length === 0,
  };
  const others = new Map<string, ShutdownRow[]>();
  for (const { row, profile, working } of entries) {
    if (row.kind === 'terminal') inventory.terminals = true;
    // Working sessions are the one question, whichever profile they belong to.
    if (working && row.kind === 'agent') inventory.workingAgents.push(row);
    else if (working && row.kind === 'terminal') inventory.workingTerminals.push(row);
    else if (profile !== null && profile === names.currentProfile) inventory.running.push(row);
    else {
      const label = (profile !== null && names.profile(profile)) || OTHER_PROFILES;
      others.set(label, [...(others.get(label) ?? []), row]);
    }
  }
  inventory.others = [...others].map(([profile, rows]) => ({ profile, rows }));
  return inventory;
}

/** The dialog's first view, from the sessions this window already holds. Reads nothing. */
export function cachedInventory(
  sessions: readonly Session[] | undefined,
  names: InventoryNames,
): ShutdownInventory {
  const entries = (sessions ?? [])
    .filter((session) => LIVE.has(session.status))
    .map((session): Entry => {
      const project = names.project(session.project_id);
      return {
        row: {
          id: session.id,
          name: names.session(session.id) ?? session.id.slice(0, 8),
          project: project?.name ?? null,
          kind: session.kind,
          note: null,
        },
        profile: project?.profile ?? null,
        working:
          session.kind === 'agent'
            ? session.status === 'running' || session.status === 'starting'
            : session.kind === 'terminal' && !!session.detected_agent_type,
      };
    });
  return group(entries, names);
}

/** The daemon's review: what will be stopped, and what is left running and why. */
export function reviewedInventory(
  owners: readonly HostShutdownOwner[],
  names: InventoryNames,
): ShutdownInventory {
  return group(
    owners.map((owner): Entry => ({
      row: {
        id: owner.session_id,
        name: names.session(owner.session_id) ?? owner.title ?? owner.session_id.slice(0, 8),
        project: names.project(owner.project_id)?.name ?? null,
        kind: owner.kind,
        note: owner.blocker ? blockerNote(owner.blocker) : huddleNote(owner.huddle_lifecycle),
      },
      profile: owner.profile_id,
      working: owner.working,
    })),
    names,
  );
}

/** Exactly the sessions shown under Working now: pressing Shut down consents to these. */
export function consentedSessions(inventory: ShutdownInventory): string[] {
  return [...inventory.workingAgents, ...inventory.workingTerminals].map((row) => row.id);
}
