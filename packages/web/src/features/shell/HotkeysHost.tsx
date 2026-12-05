import { useEffect } from 'react';
import { useNavigate } from 'react-router';
import { desktopBridge } from '../../lib/desktop';
import {
  actionForBinding,
  eventBinding,
  getHotkeyAction,
  getHotkeyHandler,
  hotkeyNeedsCapture,
  PROJECT_HOTKEY_ACTIONS,
  registerHotkey,
  setHotkeyOverrides,
  yieldsToTerminal,
} from '../../lib/navigation/hotkeys';
import { useProfileSettings, useProjects } from '../../lib/queries/queries';
import { useCurrentProfileId } from '../profile/profile-store';
import { orderByDrag } from '../workspace/sessions/session-order';

/**
 * A focused terminal owns its keys — the dispatcher yields ⌃A/⌃` etc. to it,
 * and on a Windows client every plain Ctrl+letter (`yieldsToTerminal`).
 */
function terminalFocused(): boolean {
  const el = document.activeElement;
  return el instanceof Element && el.closest('.xterm') !== null;
}

/**
 * Whether the caret is inside a Monaco editor, which binds the `editor: true`
 * actions on the instance itself. Outside one, those keys are the shell's to
 * dispatch — otherwise ⌘S in a rendered preview, or in a pane focused by its tab
 * chip, fell through to the browser's Save Page dialogue (SPEC §11).
 */
function monacoFocused(): boolean {
  const el = document.activeElement;
  return el instanceof Element && el.closest('.monaco-editor') !== null;
}

/**
 * Installs the one global hotkey dispatcher and keeps the effective bindings in
 * sync with the profile's overrides (SPEC §11). Mounted once in the shell.
 * Editor actions (save, word wrap) are bound inside Monaco, so the bubbling
 * dispatcher skips them there. Save and compile are captured first and routed
 * through the workspace's logical active tab; see the capture handler below.
 */
export function HotkeysHost() {
  const navigate = useNavigate();
  const profileId = useCurrentProfileId();
  const projects = useProjects(profileId ?? undefined);
  const settings = useProfileSettings(profileId ?? undefined);
  const overrides = settings.data?.['hotkeys'];

  useEffect(() => {
    setHotkeyOverrides(
      overrides && typeof overrides === 'object'
        ? (overrides as Record<string, string>)
        : undefined,
    );
  }, [overrides]);

  // Shell-owned so project switching works from the dashboard as well as a workspace.
  useEffect(() => {
    if (profileId === null) return;
    const ordered = orderByDrag(
      (projects.data ?? []).filter((project) => !project.archived),
      settings.data?.projectOrder ?? [],
    );
    const unregister = PROJECT_HOTKEY_ACTIONS.map((action, index) =>
      registerHotkey(action.id, () => {
        const project = ordered[index];
        if (project) void navigate(`/project/${project.id}`);
      }),
    );
    return () => unregister.forEach((remove) => remove());
  }, [navigate, profileId, projects.data, settings.data?.projectOrder]);

  // Closing the window is a shell action, not a workspace one: it belongs here
  // so it works on the dashboard too. In the desktop shell only the main
  // process can do it (a renderer's close() is ignored for a window it did not
  // open); in a browser tab the chrome has already acted on ⌘W by the time this
  // runs, and `window.close()` is the honest fallback for a script-opened one.
  useEffect(
    () =>
      registerHotkey('window.close', () => {
        const bridge = desktopBridge();
        if (bridge?.closeWindow) bridge.closeWindow();
        else window.close();
      }),
    [],
  );

  useEffect(() => {
    // Save and compile use the workspace's LOGICAL focused pane, not whichever
    // Monaco instance still owns document.activeElement. App-global actions are
    // also captured while Monaco has focus: Monaco consumes some chords (⌘K is
    // its chord prefix) before a bubbling DOM listener can see them. Editor
    // actions other than save and compile still belong to the Monaco instance itself.
    const onCaptureKey = (e: KeyboardEvent) => {
      if (e.target instanceof Element && e.target.closest('[data-hotkey-recording]')) return;
      const binding = eventBinding(e);
      if (!binding) return;
      const id = actionForBinding(binding);
      if (!id) return;
      const action = getHotkeyAction(id);
      if (!action || !hotkeyNeedsCapture(action, monacoFocused())) return;
      if (yieldsToTerminal(action, binding) && terminalFocused()) return;
      const handler = getHotkeyHandler(id);
      if (!handler) return;
      e.preventDefault();
      e.stopPropagation();
      if (!action.hold || !e.repeat) handler();
    };
    const onKey = (e: KeyboardEvent) => {
      const binding = eventBinding(e);
      if (!binding) return;
      const id = actionForBinding(binding);
      if (!id) return;
      const action = getHotkeyAction(id);
      if (!action) return;
      if (action.editor && monacoFocused()) return; // the caret's editor owns them
      if (yieldsToTerminal(action, binding) && terminalFocused()) return;
      const handler = getHotkeyHandler(id);
      if (!handler) return;
      e.preventDefault();
      handler();
    };
    window.addEventListener('keydown', onCaptureKey, true);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onCaptureKey, true);
      window.removeEventListener('keydown', onKey);
    };
  }, []);

  return null;
}
