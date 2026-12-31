import { HostIdentity, HostHeader, HostAppearanceTheme } from '../host/host-appearance';
import { LandscapeWallpaper } from '../host/background/LandscapeWallpaper';
import { useBackgroundUrl, useHostBackground } from '../host/background/preferences';
import { useWallpaperInk } from '../host/background/chrome-contrast';
import { useEffect, useRef, useState, type ReactNode, type CSSProperties } from 'react';
import { House, Monitor, Settings2, ShieldCheck } from 'lucide-react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ControlTray } from '../../components/ui/control-tray';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { ErrorBoundary } from '../../components/error-boundary';
import { installBrowserTransport } from '../../lib/transport/browser-transport';
import { wsManager } from '../../lib/transport/ws';
import { DeviceAccess } from './DeviceAccess';
import { PhoneWorkspace } from '../mobile/PhoneWorkspace';
import { watchPushNotifications } from './push-notifications';
import type { RemoteClient } from './client';
import { RemoteHostUpdates } from '../host-updates/RemoteHostUpdates';
import { useHostInfo } from '../../lib/queries/queries';
import { useDocumentTitle } from '../shell/title/document-title';
import { HostReleaseNotes } from '../release-notes/HostReleaseNotes';

function ConnectedHostTitle({ projectName }: { projectName: string }) {
  const host = useHostInfo();
  useDocumentTitle('hostname', host.data?.hostname);
  useDocumentTitle('page', projectName);
  return null;
}

function PhoneHostSurface({ children, admitted }: { children: ReactNode; admitted: boolean }) {
  const root = useRef<HTMLDivElement>(null);
  const { background } = useHostBackground(admitted);
  const image = useBackgroundUrl(
    background.pattern === 'image' ? background.image?.cropped : undefined,
  );
  useWallpaperInk(root, background.pattern, image);
  return (
    <div
      ref={root}
      className="remote-connected"
      data-workspace-chrome
      data-host-background={background.pattern}
      style={
        image ? ({ '--host-background-image': `url("${image}")` } as CSSProperties) : undefined
      }
    >
      <LandscapeWallpaper pattern={background.pattern} />
      {children}
    </div>
  );
}

export function ConnectedHost({
  client,
  initialProject,
  notificationTarget,
  hostName,
  leave,
  settings,
}: {
  client: RemoteClient;
  initialProject: string;
  notificationTarget?: import('@puddle/shared').NotificationTarget;
  hostName: string;
  leave(): void;
  settings(): void;
}) {
  const [state, setState] = useState(client.state);
  const [admitted, setAdmitted] = useState(false);
  const [devices, setDevices] = useState(false);
  useEffect(() => {
    if (notificationTarget) setDevices(false);
  }, [notificationTarget]);
  const [projectName, setProjectName] = useState('');
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: { retry: false, staleTime: 5_000 },
          mutations: { retry: false },
        },
      }),
  );
  useEffect(() => {
    installBrowserTransport(client);
    wsManager.switchHost();
    const off = client.onState(() => {
      setState(client.state);
      if (client.state === 'ready') {
        setAdmitted(true);
        void queryClient.invalidateQueries();
      }
    });
    const offPush = watchPushNotifications(client);
    client.start();
    return () => {
      off();
      offPush();
      client.close();
      wsManager.switchHost();
      installBrowserTransport(null);
      queryClient.clear();
    };
  }, [client, queryClient]);
  const status =
    state === 'ready'
      ? 'Connected'
      : state === 'pairing'
        ? 'Waiting for host approval'
        : state === 'rejected'
          ? 'Pairing required or access revoked'
          : 'Reconnecting…';
  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary scope="remote host">
        <HostAppearanceTheme enabled={admitted} />
        {admitted && <ConnectedHostTitle projectName={projectName} />}
        <HostReleaseNotes hostKey={client.scope} enabled={state === 'ready' && admitted} />
        <PhoneHostSurface admitted={admitted}>
          <HostHeader enabled={admitted}>
            <Button
              variant="ghost"
              size="icon"
              data-wallpaper-ink=""
              aria-label="All projects"
              onClick={leave}
            >
              <House />
            </Button>
            <button
              className="min-w-0 flex-1 truncate rounded-[var(--ui-radius)] px-2 text-left font-sans text-xs text-fg-muted hover:bg-elevated hover:text-fg"
              data-wallpaper-ink=""
              aria-label="Back to all projects"
              title={projectName ? `${hostName}/${projectName}` : hostName}
              onClick={leave}
            >
              <HostIdentity name={hostName} enabled={admitted} />
              {projectName && `/${projectName}`}
            </button>
            <span role="status" className={state === 'ready' ? 'sr-only' : 'text-xs text-fg-muted'}>
              {status}
            </span>
            <ControlTray label="Host controls" wallpaperInk className="remote-controls">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Paired browsers"
                disabled={state !== 'ready'}
                onClick={() => setDevices(true)}
              >
                <ShieldCheck />
              </Button>
              <Button variant="ghost" size="icon" aria-label="Settings" onClick={settings}>
                <Settings2 />
              </Button>
              {admitted && <RemoteHostUpdates hostName={hostName} />}
            </ControlTray>
          </HostHeader>
          {!admitted && (
            <div className="flex min-h-0 flex-1 items-center justify-center p-6">
              <div className="max-w-sm space-y-5 text-center">
                <Monitor className="mx-auto size-8 text-fg-muted" />
                <h1 className="text-lg font-semibold">
                  {state === 'pairing' ? 'Approve this browser' : status}
                </h1>
                {state === 'pairing' && client.pendingDevice && (
                  <>
                    <p className="text-sm text-fg-secondary">
                      Open Remote & Sync → Connected browsers on your host and approve this
                      browser’s identity.
                    </p>
                    <code className="block break-all rounded-md bg-surface p-3 text-xs">
                      {client.pendingDevice.peer}
                    </code>
                    <p className="text-xs text-fg-muted">Or run on the host:</p>
                    <code className="block break-all text-xs">{`puddle remote approve ${client.pendingDevice.id}`}</code>
                  </>
                )}
                <Button variant="ghost" onClick={leave}>
                  Back to projects
                </Button>
              </div>
            </div>
          )}
          {admitted && (
            <div className="remote-workspace">
              <PhoneWorkspace
                connected={state === 'ready' && !devices}
                initialProject={initialProject}
                notificationTarget={notificationTarget}
                hostName={hostName}
                onProjectName={setProjectName}
              />
            </div>
          )}
          <Dialog open={devices} onOpenChange={setDevices}>
            <DialogContent>
              <DialogHeader>
                <DialogTitle>Paired browsers</DialogTitle>
                <DialogDescription>{hostName}</DialogDescription>
              </DialogHeader>
              {devices && <DeviceAccess client={client} leave={leave} />}
            </DialogContent>
          </Dialog>
        </PhoneHostSurface>
      </ErrorBoundary>
    </QueryClientProvider>
  );
}
