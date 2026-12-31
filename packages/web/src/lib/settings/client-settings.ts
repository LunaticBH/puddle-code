import { useSyncExternalStore } from 'react';
import type { TerminalTabView } from '@puddle/shared';
import {
  appearanceFont,
  CODE_FONTS,
  UI_FONTS,
  type CodeFont,
  type UiFont,
} from '../appearance/fonts';
import {
  DEFAULT_CURSOR_PACKAGE,
  normaliseCursorPackage,
  type CursorPackageId,
} from '../appearance/cursor-packages';
import {
  APPEARANCE_PRESETS,
  DEFAULT_APPEARANCE_PRESET,
  isAppearancePreset,
  type AppearancePreset,
} from '../appearance/presets';
import { notifyThemeChange } from '../appearance/theme';

export const SIDEBAR_POSITIONS = ['left', 'right', 'top', 'bottom'] as const;
export type SidebarPosition = (typeof SIDEBAR_POSITIONS)[number];

export function isSidebarPosition(value: unknown): value is SidebarPosition {
  return SIDEBAR_POSITIONS.some((position) => position === value);
}

export const SIDEBAR_ALIGNMENTS = ['stretch', 'start', 'centre', 'end'] as const;
export type SidebarAlignment = (typeof SIDEBAR_ALIGNMENTS)[number];

export function isSidebarAlignment(value: unknown): value is SidebarAlignment {
  return SIDEBAR_ALIGNMENTS.some((alignment) => alignment === value);
}

export function isHorizontalDock(position: SidebarPosition) {
  return position === 'top' || position === 'bottom';
}

export function dockTooltipSide(position: SidebarPosition): SidebarPosition {
  return { left: 'right', right: 'left', top: 'bottom', bottom: 'top' }[
    position
  ] as SidebarPosition;
}

/**
 * Client-scope settings (SPEC §11): per-browser, in localStorage. Profile and
 * daemon scopes live server-side and have their own settings sections.
 */
export interface ClientSettings {
  appearancePreset: AppearancePreset;
  uiFontSize: number;
  uiFont: UiFont;
  translucentPanels: boolean;
  reduceMotion: boolean;
  /** Briefly identify the host when returning to this window or browser tab. */
  showHostOnFocus: boolean;
  /** Pointer, interactive-hover, and text-caret treatment across the UI. */
  cursorPackage: CursorPackageId;
  terminalFontSize: number;
  terminalFont: CodeFont;
  editorFont: CodeFont;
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
  sidebarPosition?: SidebarPosition;
  sidebarAlignment: SidebarAlignment;
  sessionStatusBar: boolean;
  sessionStatusBarPosition: SidebarPosition;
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
  sessionActivityGroups: boolean;
}

export const DEFAULT_CLIENT_SETTINGS: ClientSettings = {
  appearancePreset: DEFAULT_APPEARANCE_PRESET,
  ...APPEARANCE_PRESETS[DEFAULT_APPEARANCE_PRESET].fonts,
  translucentPanels: true,
  reduceMotion: false,
  showHostOnFocus: false,
  cursorPackage: DEFAULT_CURSOR_PACKAGE,
  density: 'compact',
  sidebarAlignment: 'stretch',
  sessionStatusBar: true,
  sessionStatusBarPosition: 'left',
  terminalScrollback: 20000,
  editorTabSize: 2,
  editorWordWrap: false,
  editorLinkSshHost: '',
  projectBasedLayout: true,
  showAllProjectSessions: false,
  sessionActivityGroups: true,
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
 * chosen: the chat, now that it renders the transcript (chat-mode C9, SPEC §8,
 * roadmap section 3.7). It was Terminal while the chat was an empty shell.
 * Browsers that never chose follow the change, because the choice is stored
 * only when made.
 */
export const DEFAULT_AGENT_SESSION_VIEW: TerminalTabView = 'chat';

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

/** The fork's enumerated values, after upstream's appearance normalisation. */
function withAgentSessionView(settings: ClientSettings): ClientSettings {
  const { agentSessionView, ...rest } = settings;
  const view = normaliseAgentSessionView(agentSessionView);
  return { ...rest, ...(view ? { agentSessionView: view } : {}) };
}

function load(): ClientSettings {
  if (cache) return cache;
  let stored: Partial<ClientSettings> = {};
  try {
    stored = JSON.parse(localStorage.getItem(KEY) ?? '{}') as Partial<ClientSettings>;
  } catch {
    // Corrupt JSON → fall back to defaults.
  }
  const preset = stored?.appearancePreset;
  const merged = {
    ...DEFAULT_CLIENT_SETTINGS,
    ...APPEARANCE_PRESETS[isAppearancePreset(preset) ? preset : DEFAULT_APPEARANCE_PRESET].fonts,
    ...reconcileTerminalScrollback(reconcileProjectScopeSettings(stored)),
  };
  cache = withAgentSessionView(normaliseClientAppearance(merged));
  return cache;
}

function normaliseClientAppearance(settings: ClientSettings): ClientSettings {
  const appearancePreset = isAppearancePreset(settings.appearancePreset)
    ? settings.appearancePreset
    : DEFAULT_APPEARANCE_PRESET;
  const { fonts } = APPEARANCE_PRESETS[appearancePreset];
  return {
    ...settings,
    appearancePreset,
    translucentPanels: settings.translucentPanels !== false,
    sidebarAlignment: isSidebarAlignment(settings.sidebarAlignment)
      ? settings.sidebarAlignment
      : DEFAULT_CLIENT_SETTINGS.sidebarAlignment,
    sessionStatusBar: settings.sessionStatusBar !== false,
    sessionStatusBarPosition: isSidebarPosition(settings.sessionStatusBarPosition)
      ? settings.sessionStatusBarPosition
      : DEFAULT_CLIENT_SETTINGS.sessionStatusBarPosition,
    uiFont: UI_FONTS.includes(settings.uiFont) ? settings.uiFont : fonts.uiFont,
    terminalFont: CODE_FONTS.includes(settings.terminalFont)
      ? settings.terminalFont
      : fonts.terminalFont,
    editorFont: CODE_FONTS.includes(settings.editorFont) ? settings.editorFont : fonts.editorFont,
    sidebarPosition: isSidebarPosition(settings.sidebarPosition)
      ? settings.sidebarPosition
      : undefined,
    cursorPackage: normaliseCursorPackage(settings.cursorPackage),
  };
}

/** Non-colour knobs still flow through CSS variables / data attributes. */
function applyToDocument(settings: ClientSettings): void {
  document.documentElement.style.setProperty('--ui-font-size', `${settings.uiFontSize}px`);
  document.documentElement.style.setProperty('--font-sans', appearanceFont(settings.uiFont));
  document.documentElement.style.setProperty(
    '--editor-font',
    appearanceFont(settings.editorFont, true),
  );
  document.documentElement.style.setProperty(
    '--terminal-font',
    appearanceFont(settings.terminalFont, true),
  );
  // Drives the `compact:` utilities (app.css @custom-variant).
  document.documentElement.dataset['density'] = settings.density;
  document.documentElement.dataset['appearancePreset'] = settings.appearancePreset;
  document.documentElement.dataset['translucentPanels'] = String(settings.translucentPanels);
  document.documentElement.dataset['reduceMotion'] = String(
    settings.reduceMotion || matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  document.documentElement.dataset['cursorPackage'] = settings.cursorPackage;
}

export function clientSettings(): ClientSettings {
  return load();
}

export function updateClientSettings(patch: Partial<ClientSettings>): void {
  const current = load();
  const fonts =
    isAppearancePreset(patch.appearancePreset) &&
    patch.appearancePreset !== current.appearancePreset
      ? APPEARANCE_PRESETS[patch.appearancePreset].fonts
      : undefined;
  const merged = { ...current, ...fonts, ...patch };
  cache = withAgentSessionView(normaliseClientAppearance(merged));
  localStorage.setItem(KEY, JSON.stringify(cache));
  applyToDocument(cache);
  if (cache.appearancePreset !== current.appearancePreset) notifyThemeChange();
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
