import { useSyncExternalStore } from 'react';
import type { TerminalTabView } from '@puddle/shared';
import {
  DEFAULT_CURSOR_PACKAGE,
  normaliseCursorPackage,
  type CursorPackageId,
} from '../appearance/cursor-packages';

/**
 * Client-scope settings (SPEC §11): per-browser, in localStorage. Profile and
 * daemon scopes live server-side and have their own settings sections.
 */
export interface ClientSettings {
  uiFontSize: number;
  reduceMotion: boolean;
  /** Briefly identify the host when returning to this window or browser tab. */
  showHostOnFocus: boolean;
  /** Pointer, interactive-hover, and text-caret treatment across the UI. */
  cursorPackage: CursorPackageId;
  terminalFontSize: number;
  /** Experimental reading view for agent main terminals; session choices override it. */
  rippleEnabled: boolean;
  /**
   * What an agent session tab shows when it has no stored view of its own
   * (chat-mode C7): the chat or the terminal. Applies only where the chat is
   * offered; a tab's own choice overrides it. Absent until chosen, following
   * `DEFAULT_AGENT_SESSION_VIEW` (read it through `agentSessionViewOf`), because
   * every change writes the whole snapshot and a stored default would never move.
   */
  agentSessionView?: TerminalTabView;
  /** Monaco text size; intentionally independent from the terminal size. */
  editorFontSize: number;
  density: 'compact' | 'comfortable';
  terminalScrollback: number;
  /** Editor keys are stored now, consumed when the editor lands in Phase 3. */
  editorTabSize: number;
  editorWordWrap: boolean;
  /** `user@host` for `vscode://`/`cursor://` remote deep links; `''` = unset. */
  editorLinkSshHost: string;
  /**
   * Project-based layout (SPEC §11): the centre editor keeps a layout per
   * project instead of one profile-wide surface. ON by default since 2026-08-04
   * — a project's panes are what you want back when you return to it.
   */
  projectBasedLayout: boolean;
  /**
   * Whether the right sidebar lists every project's sessions (grouped by
   * project) or only the current project's. Independent of
   * `projectBasedLayout` since 2026-08-03 — the two were one setting through
   * v0.0.24, which forced a per-project editor layout on anyone who wanted a
   * focused session list, and vice versa (see the load() migration).
   */
  showAllProjectSessions: boolean;
}

export const DEFAULT_CLIENT_SETTINGS: ClientSettings = {
  // 1.1× the browser default (16px) — the whole rem-based scale follows.
  uiFontSize: 16,
  reduceMotion: false,
  showHostOnFocus: false,
  cursorPackage: DEFAULT_CURSOR_PACKAGE,
  terminalFontSize: 13,
  rippleEnabled: false,
  editorFontSize: 14,
  density: 'compact',
  terminalScrollback: 20000,
  editorTabSize: 2,
  editorWordWrap: false,
  editorLinkSshHost: '',
  projectBasedLayout: true,
  showAllProjectSessions: true,
};

const KEY = 'puddle.client-settings';
const listeners = new Set<() => void>();
let cache: ClientSettings | null = null;

/**
 * The two settings that used to be one, reconciled in both directions so a
 * stored choice survives the split (2026-08-03) and nothing flips under anyone:
 *
 *  - a snapshot from before `projectBasedLayout` existed carries only
 *    `showAllProjectSessions`; its OFF state is what project-based layout came
 *    to mean, so it seeds the layout setting;
 *  - a snapshot from v0.0.22–v0.0.24 carries only `projectBasedLayout`, and it
 *    was scoping that window's sidebar too — so it seeds the sidebar setting,
 *    which keeps the window looking exactly as it did until either is changed.
 *
 * Exported for the unit test; `load` is the only caller.
 */
export function reconcileProjectScopeSettings(
  stored: Partial<ClientSettings>,
): Partial<ClientSettings> {
  const out = { ...stored };
  if (out.projectBasedLayout === undefined && out.showAllProjectSessions !== undefined) {
    out.projectBasedLayout = !out.showAllProjectSessions;
  }
  if (out.showAllProjectSessions === undefined && out.projectBasedLayout !== undefined) {
    out.showAllProjectSessions = !out.projectBasedLayout;
  }
  return out;
}

/**
 * The original 5,000-line default is small enough for a wrapped `tqdm` run to
 * evict everything that preceded the progress bar. Settings snapshots store
 * every field, so changing only the default would strand existing clients on
 * that value; migrate the exact old default while preserving every deliberate
 * larger or smaller choice.
 */
export function reconcileTerminalScrollback(
  stored: Partial<ClientSettings>,
): Partial<ClientSettings> {
  return stored.terminalScrollback === 5000
    ? { ...stored, terminalScrollback: DEFAULT_CLIENT_SETTINGS.terminalScrollback }
    : stored;
}

/**
 * What an agent session tab opens in when neither the tab nor the browser has
 * chosen. Terminal until the chat shows the conversation: the chat is an empty
 * shell until C9 renders the transcript, and C9 turns this to Chat (SPEC §8,
 * chat-mode roadmap section 3.7 asks for Chat). Browsers that never chose
 * follow the change, because the choice is stored only when made.
 */
export const DEFAULT_AGENT_SESSION_VIEW: TerminalTabView = 'terminal';

/** The view an absent tab `view` follows: the browser's choice, else the default. */
export function agentSessionViewOf(
  settings: Pick<ClientSettings, 'agentSessionView'>,
): TerminalTabView {
  return settings.agentSessionView ?? DEFAULT_AGENT_SESSION_VIEW;
}

/**
 * The agent session view from storage or an import: only the two views count,
 * and anything else is no choice, which follows the default.
 */
export function normaliseAgentSessionView(value: unknown): TerminalTabView | undefined {
  return value === 'terminal' || value === 'chat' ? value : undefined;
}

/** Enumerated values a stored snapshot or an import may carry in any shape. */
function normalise(settings: ClientSettings): ClientSettings {
  const { agentSessionView, ...rest } = settings;
  const view = normaliseAgentSessionView(agentSessionView);
  return {
    ...rest,
    cursorPackage: normaliseCursorPackage(settings.cursorPackage),
    ...(view ? { agentSessionView: view } : {}),
  };
}

function load(): ClientSettings {
  if (cache) return cache;
  let stored: Partial<ClientSettings> = {};
  try {
    stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<ClientSettings>;
  } catch {
    // Corrupt JSON → fall back to defaults.
  }
  cache = normalise({
    ...DEFAULT_CLIENT_SETTINGS,
    ...reconcileTerminalScrollback(reconcileProjectScopeSettings(stored)),
  });
  return cache;
}

/** Non-colour knobs still flow through CSS variables / data attributes. */
function applyToDocument(settings: ClientSettings): void {
  document.documentElement.style.setProperty('--ui-font-size', `${settings.uiFontSize}px`);
  // Drives the `compact:` utilities (app.css @custom-variant).
  document.documentElement.dataset['density'] = settings.density;
  document.documentElement.dataset['reduceMotion'] = String(
    settings.reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  document.documentElement.dataset['cursorPackage'] = settings.cursorPackage;
}

export function clientSettings(): ClientSettings {
  return load();
}

export function updateClientSettings(patch: Partial<ClientSettings>): void {
  cache = normalise({ ...load(), ...patch });
  localStorage.setItem(KEY, JSON.stringify(cache));
  applyToDocument(cache);
  for (const listener of listeners) listener();
}

export function initClientSettings(): void {
  applyToDocument(load());
  matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () =>
    applyToDocument(load()),
  );
}

export function useClientSettings(): ClientSettings {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => load(),
  );
}
