import type { HostUpdateDaemonHandoff } from '@puddle/shared';
import type { HostAdmission } from '../../host/lifecycle/admission.js';
import type { RuntimeConnections } from '../../runtime/transport/connections.js';
import { HostUpdatePause } from './pause.js';

type Participant = Pick<HostAdmission, 'pause'>;

/** Application writers drain while their downstream launch/observation services stay live. */
export function daemonUpdatePause(deps: {
  clients: readonly Participant[];
  /**
   * Continues (M16c). Before the imports: a continue calls the session
   * service, so it pauses before it, and its build ends through its own
   * cancel. Release collection leaves it out with the imports.
   */
  historyContinues?: Participant;
  /**
   * History imports (fork 87). Paused with the clients, because a running upload
   * holds client admission: pausing it ends the upload, so admission drains.
   * Release collection leaves them out (`releaseCollectionPause`).
   */
  history?: Participant;
  /**
   * Past-chat searches (M9a). Before the index in the same group, so no
   * search opens the index after the index's pause gave its threads up.
   * Release collection leaves it out with the index.
   */
  historySearch?: Participant;
  /**
   * The history index's demand windows (M8b). After the imports in the same
   * group, so an import ends through its own cancel first. Release collection
   * leaves it out too: a window ends on its own within two minutes.
   */
  historyIndex?: Participant;
  upkeep: Participant;
  retention: Participant;
  programmes: Participant;
  huddles?: Participant;
  huddleSessions?: Participant;
  huddleCompletions?: Participant;
  huddleReadouts?: Participant;
  huddleRecovery?: Participant;
  compilation: Participant;
  catalogue: Participant;
  markers: Participant;
  launcher?: Participant;
  sessions: Participant;
  controls: Participant;
  notebooks: Participant;
  notifications: Participant;
  /** Auto-continue calls the session service, so it pauses before it. */
  autoContinue?: Participant;
  cleanup: Participant;
  connections: Participant & Pick<RuntimeConnections, 'controllerIdentity'>;
  reconciler: Participant;
  /**
   * History route writes (M12a). Last, after the reconciler: attach, retire
   * and the settings PATCH queue them. Release collection keeps it (it is not
   * in `releaseCollectionPause`'s overrides): writing a route file changes the
   * runtime folder's times, which a retention sweep's proof stamp records.
   */
  historyGrants?: Participant;
  /**
   * Peer route writes (peer agents X10). In the same last stage as the
   * history grants, for the same reasons, and kept by release collection too.
   */
  peerGrants?: Participant;
  refreshAccounts(): void;
}) {
  const pause = new HostUpdatePause([
    [
      ...deps.clients,
      ...(deps.historyContinues ? [deps.historyContinues] : []),
      ...(deps.history ? [deps.history] : []),
      ...(deps.historySearch ? [deps.historySearch] : []),
      ...(deps.historyIndex ? [deps.historyIndex] : []),
      deps.upkeep,
      deps.retention,
    ],
    [
      deps.programmes,
      ...(deps.autoContinue ? [deps.autoContinue] : []),
      ...(deps.huddles ? [deps.huddles] : []),
      ...(deps.huddleSessions ? [deps.huddleSessions] : []),
      ...(deps.huddleCompletions ? [deps.huddleCompletions] : []),
      ...(deps.huddleReadouts ? [deps.huddleReadouts] : []),
      ...(deps.huddleRecovery ? [deps.huddleRecovery] : []),
      deps.compilation,
      deps.catalogue,
      deps.markers,
    ],
    deps.launcher ? [deps.launcher] : [],
    [deps.sessions, deps.controls, deps.notebooks],
    [deps.notifications, deps.cleanup],
    [deps.connections],
    [deps.reconciler],
    ...(deps.historyGrants || deps.peerGrants
      ? [
          [
            ...(deps.historyGrants ? [deps.historyGrants] : []),
            ...(deps.peerGrants ? [deps.peerGrants] : []),
          ],
        ]
      : []),
  ]);
  return async (
    timeoutMs?: number,
  ): Promise<{ release(): void; outgoing: HostUpdateDaemonHandoff['outgoing'] }> => {
    let held: Awaited<ReturnType<HostUpdatePause['acquire']>>;
    try {
      held = await pause.acquire(timeoutMs);
    } catch (error) {
      // acquire() already unwound any partial pause before rejecting.
      deps.refreshAccounts();
      throw error;
    }
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      held.release();
      // Login exits during maintenance may have missed their best-effort check.
      deps.refreshAccounts();
    };
    const controller = deps.connections.controllerIdentity();
    if (!controller) {
      release();
      throw new Error('Daemon controller ended during update inspection');
    }
    return { release, outgoing: { pid: process.pid, controller } };
  };
}

/**
 * Request admission as a host update pauses it: long admitted work, such as
 * removing a deleted profile's folder, is told to stop so the drain is not
 * held (`HostAdmission.draining`). Release collection pauses admission
 * plainly, so a routine pass never cuts such work short.
 */
export function stoppingLongWork(admission: Pick<HostAdmission, 'pause'>): Participant {
  return { pause: () => admission.pause({ stopLongWork: true }) };
}

/**
 * Release collection's pause: the update pause without continues, history
 * imports, searches or the history index. None creates a release reference, and collection runs
 * every 30 minutes off Windows, so it must not end a running upload, import
 * or index build. An upload holds client admission, so a pass during one waits
 * out its deadline and skips, as it does for any long request.
 */
export function releaseCollectionPause(deps: Parameters<typeof daemonUpdatePause>[0]) {
  return daemonUpdatePause({
    ...deps,
    historyContinues: undefined,
    history: undefined,
    historySearch: undefined,
    historyIndex: undefined,
    // historyGrants and peerGrants stay: no route file may change a runtime folder under a sweep.
  });
}
