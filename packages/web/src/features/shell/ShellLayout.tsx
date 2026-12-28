import { watchSidebar } from '../../lib/queries/worktree-updates';
import { supportsApplicationFeature } from '@puddle/shared';
import { useWallpaperInk } from '../host/background/chrome-contrast';
import { LandscapeWallpaper } from '../host/background/LandscapeWallpaper';
import { useBackgroundUrl, useHostBackground } from '../host/background/preferences';
import '../host/background/background.css';
import { Search } from 'lucide-react';
import { ProjectSwitcher } from './ProjectSwitcher';
import { ShellControls } from './ShellControls';
import { ContentMotion } from '../../components/ui/content-motion';
import { IdentityMenuContent } from '../../components/identity-menu-content';
import { ContextMenu, ContextMenuTrigger } from '../../components/ui/context-menu';
import { usePatchProfileSettings } from '../../lib/queries/queries';
import { customHostColourSupported } from '../../lib/transport/protocol-support';
import { HostPeekOverlay } from '../host/HostPeekOverlay';
import {
  HostGlyph,
  HostAppearanceTheme,
  DesktopHostIdentity,
  useHostAppearance,
} from '../host/host-appearance';
import './shell-header.css';
import { StorageToast } from './StorageToast';
import { useEffect } from 'react';
import { Link, Outlet, useLocation, useNavigate } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import type { Account } from '@puddle/shared';
import { overSsh } from '../../lib/transport/ssh-traffic';
import { requestTiming } from '../../lib/transport/request-timing';
import {
  applySessionStatus,
  applySessionRename,
  sessionRefreshes,
} from '../../lib/queries/session-events';
import { ErrorBoundary } from '../../components/error-boundary';
import { InlineLabelEdit } from '../../components/inline-label-edit';
import { openCommandPalette } from '../../lib/navigation/command-palette';
import { toastError } from '../../lib/transport/errors';
import { openSettings } from '../../lib/navigation/hash-route';
import { useHotkeyLabel } from '../../lib/navigation/hotkeys';
import {
  hostLabel,
  useDaemonVersion,
  useHostInfo,
  usePatchConfig,
} from '../../lib/queries/queries';
import { daemonAnswersColourQueries } from '../../lib/transport/protocol-support';
import { cssTokenReader, onThemeChange } from '../../lib/appearance/theme';
import { wsManager } from '../../lib/transport/ws';
import { Suspense, lazy, useRef, useState } from 'react';
import { NewProjectDialog } from '../dashboard/NewProjectDialog';
import { CommandPalette } from '../palette/CommandPalette';
import { HotkeysHost } from './HotkeysHost';
import { ConnectionBanner } from './ConnectionBanner';
import { useCurrentProfileId } from '../profile/profile-store';
import { NewSessionProvider, useNewSession } from './new-session-context';
import { UpdateToast } from './UpdateToast';
import { HostUpdateToast } from '../host-updates/HostUpdateToast';
import { HostReleaseNotes } from '../release-notes/HostReleaseNotes';
import { ReleaseNotesHost } from '../release-notes/ReleaseNotesHost';
import { useLocalSyncEngine } from './use-local-sync-engine';
import { useWaitingNotifications } from './use-waiting-notifications';
import { desktopWindowContext } from '../windows/window-context';
import { useProjectWindowDrop } from '../windows/drag/project-drag';
import { desktopBridge, useDesktopFullScreen } from '../../lib/desktop';
import { cn } from '../../lib/utils';

// Under the macOS desktop shell the native title bar is hidden and the top
// bar IS the title bar: draggable, inset on the left for the inlaid traffic
// lights (positioned by the shell at x:12 and ending at x:72).
const shellTitleBar = desktopBridge() !== undefined && /Mac/.test(navigator.platform);

// Settings (all eight sections) load only when the dialog first opens.
const SettingsDialog = lazy(() =>
  import('../settings/SettingsDialog').then((m) => ({ default: m.SettingsDialog })),
);

/** Patches live status and rename broadcasts into every cached session list. */
function useStatusCacheSync() {
  const qc = useQueryClient();
  const watches = supportsApplicationFeature(useDaemonVersion().data?.protocol, {
    major: 28,
    minor: 44,
  });
  useEffect(() => (watches ? watchSidebar(qc) : undefined), [qc, watches]);
  useEffect(() => {
    let catalogueTimer: ReturnType<typeof setTimeout> | undefined;
    const statuses = new Map<string, string>();
    const refreshCatalogue = () => {
      if (catalogueTimer) return;
      catalogueTimer = setTimeout(() => {
        catalogueTimer = undefined;
        void qc.invalidateQueries({ queryKey: ['project-catalogue'] }, { cancelRefetch: false });
      }, 250);
    };
    const offStatus = wsManager.onStatus((event) => {
      applySessionStatus(qc, event);
      if (statuses.get(event.session) === event.status) return;
      statuses.set(event.session, event.status);
      if (statuses.size > 2048) statuses.delete(statuses.keys().next().value!);
      refreshCatalogue();
    });
    const offRenamed = wsManager.onRenamed((event) => applySessionRename(qc, event));
    // An account's login verification lands AFTER its login PTY exits — the
    // daemon asks the agent's own auth check first, so the flag flips once the
    // dialog is already closed. The push (15.1) is what turns the settings
    // badge green without a reload.
    const offAccount = wsManager.onAccount((event) => {
      for (const [key, data] of qc.getQueriesData<Account[]>({ queryKey: ['accounts'] })) {
        if (data) {
          qc.setQueryData(
            key,
            data.map((account) =>
              account.id === event.account_id
                ? { ...account, logged_in: event.logged_in }
                : account,
            ),
          );
        }
      }
    });
    const refreshes = sessionRefreshes(qc);
    const invalidateSessions = (projectIds: string[], switched = false) => {
      refreshCatalogue();
      refreshes.invalidate(projectIds, !switched && overSsh() && requestTiming.link() !== 'fast');
    };
    const offSessionsChanged = wsManager.onSessionsChanged((event) =>
      invalidateSessions(event.project_ids),
    );
    const offSwitched = wsManager.onSessionSwitched((event) =>
      invalidateSessions([event.target_project], true),
    );
    return () => {
      clearTimeout(catalogueTimer);
      refreshes.dispose();
      offStatus();
      offRenamed();
      offAccount();
      offSessionsChanged();
      offSwitched();
    };
  }, [qc]);
}

/**
 * The way home: the chosen host glyph and the daemon's host name, as one
 * clickable block → all projects. The host tells you which machine you're
 * driving (the daemon reports it via /api/host; the origin/port never shows).
 *
 * A DOUBLE-click on the name renames the host in place — it writes the daemon's
 * `displayName` (§11 Host), the same field Settings offers — and clearing it (or
 * typing the real hostname back) unsets it, so the label falls back to the
 * hostname rather than storing it twice. As with a project header, the
 * name waits briefly on a pointer click so a double-click can start editing
 * before the projects route removes the host bar.
 */
function HomeButton() {
  const navigate = useNavigate();
  const homeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(homeTimer.current), []);
  const profileId = useCurrentProfileId();
  const patchAppearance = usePatchProfileSettings(profileId ?? '');
  const protocol = useDaemonVersion().data?.protocol;
  const appearance = useHostAppearance();
  const host = useHostInfo();
  const patchConfig = usePatchConfig();
  const [editing, setEditing] = useState(false);
  const label = hostLabel(host.data);

  const commit = (value: string) => {
    setEditing(false);
    const next = value.trim();
    if (next === label) return;
    patchConfig.mutate(
      { displayName: next === host.data?.hostname ? '' : next },
      { onError: (e) => toastError(e) },
    );
  };

  const mark = <HostGlyph icon={appearance.icon} />;
  const box = cn(
    'host-identity flex min-w-0 items-center gap-2 rounded-[var(--ui-radius)] px-2 py-1',
    shellTitleBar && '[-webkit-app-region:no-drag]',
  );
  const type = 'truncate font-sans text-xs font-normal';

  if (editing && label !== undefined) {
    return (
      <div className={box} data-wallpaper-ink="">
        {mark}
        <InlineLabelEdit
          initial={host.data?.displayName ?? label}
          maxLength={64}
          className={cn(type, 'w-40')}
          onCommit={commit}
          onCancel={() => setEditing(false)}
        />
      </div>
    );
  }
  return (
    <ContextMenu>
      <ContextMenuTrigger asChild>
        <Link
          to="/"
          className={box}
          data-wallpaper-ink=""
          aria-label={label ? label + ', all projects' : 'All projects'}
        >
          {mark}
          {label !== undefined && (
            <span
              className={type}
              onClick={(event) => {
                if (
                  !event.detail ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return;
                event.preventDefault();
                clearTimeout(homeTimer.current);
                if (event.detail === 1)
                  homeTimer.current = setTimeout(() => void navigate('/'), 400);
              }}
              onDoubleClick={() => setEditing(true)}
            >
              {label}
            </span>
          )}
        </Link>
      </ContextMenuTrigger>
      <IdentityMenuContent
        kind="host"
        colour={appearance.colour}
        onRename={() => setEditing(true)}
        onColour={(hostColour) => {
          if (profileId) patchAppearance.mutate({ hostColour }, { onError: toastError });
        }}
        pending={patchAppearance.isPending || !profileId}
        custom={customHostColourSupported(protocol)}
        onUpdates={() => openSettings('host')}
      />
    </ContextMenu>
  );
}

function CommandField() {
  const paletteKey = useHotkeyLabel('palette.toggle');
  return (
    <button
      type="button"
      aria-label="Open command palette"
      title="Open command palette"
      onClick={openCommandPalette}
      data-wallpaper-ink=""
      className="shell-command [-webkit-app-region:no-drag]"
    >
      <Search aria-hidden="true" />
      <span>Commands</span>
      {paletteKey && <kbd>{paletteKey}</kbd>}
    </button>
  );
}

function TopBar() {
  const appearance = useHostAppearance();
  // macOS hides the traffic lights in full-screen. Keep the header height
  // stable and animate only the inset. The native button offset in main.ts
  // centres the traffic lights in the header.
  const { fullScreen, animate } = useDesktopFullScreen();
  const inlaidLights = shellTitleBar && !fullScreen;
  const header = useRef<HTMLElement>(null);
  useEffect(() => {
    const element = header.current;
    const bridge = desktopBridge();
    if (!inlaidLights || !element || !bridge?.setWorkspaceHeaderHeight) return;
    const report = () => {
      const height = element.getBoundingClientRect().height;
      if (height > 0) void bridge.setWorkspaceHeaderHeight?.(height).catch(() => {});
    };
    const observer = new ResizeObserver(report);
    observer.observe(element);
    report();
    return () => observer.disconnect();
  }, [inlaidLights]);
  return (
    <header
      ref={header}
      data-host-colour={appearance.colour ?? undefined}
      onClick={(event) => {
        const target = event.target as HTMLElement;
        if (!event.currentTarget.contains(target)) return;
        if (
          target.closest(
            '[data-header-section], [aria-label="Workspace controls"], button, a, input',
          )
        )
          return;
        openCommandPalette();
      }}
      className={cn(
        'host-header workspace-header relative grid shrink-0 cursor-pointer items-center bg-transparent',
        shellTitleBar ? 'mac-workspace-header' : 'browser-workspace-header mx-1.5 mt-0.5',
        inlaidLights && 'pl-[92px] [-webkit-app-region:drag]',
        // Only a real enter/leave animates: the padding IS the name's position,
        // so easing it slides the name between the two edges instead of
        // teleporting it. A window restored already full-screen lands with no
        // motion (see `useDesktopFullScreen`).
        animate && 'transition-[padding] duration-200 ease-out',
      )}
    >
      <div
        data-header-section
        className="flex h-full min-w-0 cursor-default items-center overflow-hidden"
      >
        <HomeButton />
        <ProjectSwitcher />
      </div>
      <CommandField />
      <ShellControls draggable={inlaidLights} />
    </header>
  );
}

function ShellBody() {
  const { background } = useHostBackground();
  const image = useBackgroundUrl(
    background.pattern === 'image' ? background.image?.cropped : undefined,
  );
  const projectDrop = useProjectWindowDrop();
  useWallpaperInk(projectDrop.ref, background.pattern, image);
  useStatusCacheSync();
  useLocalSyncEngine();
  useWaitingNotifications();
  const { handler } = useNewSession();
  const profileId = useCurrentProfileId();
  const { pathname } = useLocation();
  const [creatingProject, setCreatingProject] = useState(false);
  const workspaceChrome = pathname === '/' || pathname.startsWith('/project/');
  // Report the resolved terminal colours to the daemon (protocol 14.1), which
  // answers agents' OSC 10/11 colour queries from them — the queries fire at
  // agent SPAWN, before any viewer attaches, so only the daemon reliably sees
  // them (an auto-theming agent defaulted to dark whatever the app theme).
  // Gated on a CONFIRMED >=14.1 answer, not the optimistic unknown the other
  // feature gates use: a 14.0 daemon rejects the message with an error toast.
  const version = useDaemonVersion();
  const themeToDaemon =
    version.data !== undefined && daemonAnswersColourQueries(version.data.protocol);
  useEffect(() => {
    if (!themeToDaemon) return;
    const report = () => {
      const read = cssTokenReader();
      wsManager.reportTheme(read('--text-primary'), read('--bg-base'));
    };
    report();
    return onThemeChange(report);
  }, [themeToDaemon]);
  return (
    // The frontend owns exactly one viewport; routed views provide the scroll
    // surfaces within it. Clip any missed descendant constraint here and stop
    // a nested surface at its limit from rubber-banding the whole window.
    <div
      ref={projectDrop.ref}
      data-workspace-chrome={workspaceChrome || undefined}
      data-host-background={background.pattern}
      style={
        image
          ? ({ '--host-background-image': `url("${image}")` } as React.CSSProperties)
          : undefined
      }
      data-project-window-drop-target={projectDrop.enabled || undefined}
      className="relative flex h-screen flex-col overflow-hidden overscroll-y-none bg-ground"
    >
      {workspaceChrome && <LandscapeWallpaper pattern={background.pattern} />}
      {projectDrop.active && (
        <div className="pointer-events-none absolute inset-1.5 z-50 flex items-center justify-center rounded-[var(--ui-surface-radius)] bg-accent/20">
          <span
            role="status"
            className="rounded-[var(--ui-radius)] bg-surface px-4 py-2 text-sm text-fg shadow-lg"
          >
            Return project here
          </span>
        </div>
      )}
      <HostAppearanceTheme />
      <DesktopHostIdentity />
      <HostPeekOverlay />
      {(!desktopWindowContext() || desktopWindowContext()?.identity.kind === 'host') &&
        (pathname !== '/' ? (
          <TopBar />
        ) : (
          shellTitleBar && (
            <div aria-hidden className="h-[1.875rem] shrink-0 [-webkit-app-region:drag]" />
          )
        ))}
      <main className="min-h-0 flex-1">
        {/* The routed view gets its OWN boundary so a crash in it leaves the top
            bar alive — the shell still navigates, and walking away from the
            broken route clears the boundary (`resetOn`, NOT a key: a key would
            remount the workspace on every session switch) with no reload. `App`
            keeps an outer one for the shell itself. */}
        <ErrorBoundary
          resetOn={pathname}
          scope={pathname.startsWith('/project/') ? 'workspace' : 'view'}
        >
          <ContentMotion
            className="h-full"
            motionKey={pathname.startsWith('/project/') ? 'workspace' : pathname}
          >
            <Outlet />
          </ContentMotion>
        </ErrorBoundary>
      </main>
      {/* Bottom-anchored, like the workspace's resume banner. */}
      <StorageToast />
      <ConnectionBanner />
      <UpdateToast />
      <HostUpdateToast />
      <HostReleaseNotes />
      <ReleaseNotesHost />
      <CommandPalette
        onNewSession={handler ?? undefined}
        onNewProject={() => setCreatingProject(true)}
      />
      {profileId !== null && (
        <NewProjectDialog
          profileId={profileId}
          open={creatingProject}
          onOpenChange={setCreatingProject}
        />
      )}
      {/* ALWAYS mounted (like the profile panel — the reliable one): the dialog
          gates itself on the settings store, so opening is one state flip in
          one component, with no conditional-mount gate to fall out of sync.
          The chunk loads once here, behind Suspense, instead of being warmed
          separately. */}
      <Suspense fallback={null}>
        <SettingsDialog />
      </Suspense>
      <HotkeysHost />
    </div>
  );
}

export function ShellLayout() {
  return (
    <NewSessionProvider>
      <ShellBody />
    </NewSessionProvider>
  );
}
