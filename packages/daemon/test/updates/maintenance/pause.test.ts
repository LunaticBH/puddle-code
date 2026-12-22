import { expect, it, vi } from 'vitest';
import { HostAdmission } from '../../../src/host/lifecycle/admission.js';
import { HostUpdatePause } from '../../../src/updates/maintenance/pause.js';
import {
  daemonUpdatePause,
  releaseCollectionPause,
  stoppingLongWork,
} from '../../../src/updates/maintenance/daemon.js';

it('drains launches before pausing the discovery and reconciliation they require', async () => {
  const clients = new HostAdmission();
  const launches = new HostAdmission();
  const discovery = new HostAdmission();
  const reconciliation = new HostAdmission();
  const endClient = clients.enter();
  const endLaunch = launches.enter();
  const order: string[] = [];
  const participant = (name: string, admission: HostAdmission) => ({
    pause() {
      order.push(`pause:${name}`);
      const hold = admission.pause();
      return {
        drain: hold.drain,
        release() {
          order.push(`release:${name}`);
          hold.release();
        },
      };
    },
  });
  const pause = new HostUpdatePause([
    [participant('clients', clients)],
    [participant('launches', launches)],
    [participant('discovery', discovery)],
    [participant('reconciliation', reconciliation)],
  ]);
  const pending = pause.acquire();
  expect(() => clients.enter()).toThrow();
  await expect(pause.acquire()).rejects.toThrow('already paused');
  expect(order).toEqual(['pause:clients']);
  discovery.assertOpen();
  reconciliation.assertOpen();
  endClient();
  await vi.waitFor(() => expect(order).toContain('pause:launches'));
  expect(() => launches.enter()).toThrow();
  discovery.assertOpen();
  reconciliation.assertOpen();
  endLaunch();
  const held = await pending;
  expect(() => reconciliation.enter()).toThrow();
  held.release();
  held.release();
  expect(order).toEqual([
    'pause:clients',
    'pause:launches',
    'pause:discovery',
    'pause:reconciliation',
    'release:reconciliation',
    'release:discovery',
    'release:launches',
    'release:clients',
  ]);
  const next = await pause.acquire();
  held.release(); // A stale release cannot reopen a subsequent inspection.
  expect(() => clients.enter()).toThrow();
  next.release();
  clients.assertOpen();
});

it('releases every acquired hold on a failed phase without pausing later participants', async () => {
  const clients = new HostAdmission();
  const first = clients.pause.bind(clients);
  const released = vi.fn();
  const later = vi.fn();
  const pause = new HostUpdatePause([
    [
      { pause: first },
      {
        pause: () => ({
          drain: async () => {
            throw new Error('Writer drain failed');
          },
          release: released,
        }),
      },
    ],
    [{ pause: later }],
  ]);
  await expect(pause.acquire()).rejects.toThrow('Writer drain failed');
  clients.assertOpen();
  expect(released).toHaveBeenCalledOnce();
  expect(later).not.toHaveBeenCalled();
});

it('shares a bounded deadline and never reopens participants already closed by shutdown', async () => {
  const first = new HostAdmission();
  const second = new HostAdmission();
  const release = first.enter();
  const pause = new HostUpdatePause([[first], [second]]);
  try {
    await expect(pause.acquire(10)).rejects.toThrow('deadline');
  } finally {
    release();
  }
  first.assertOpen();
  second.assertOpen();
  const held = await pause.acquire();
  first.close();
  held.release();
  expect(() => first.enter()).toThrow();
  second.assertOpen();
});

it('drains completion delivery before pausing downstream runtime observation', async () => {
  const completion = new HostAdmission(),
    controls = new HostAdmission(),
    connections = new HostAdmission();
  const endDelivery = completion.enter();
  const inert = { pause: () => ({ drain: async () => {}, release: () => {} }) };
  const pause = daemonUpdatePause({
    clients: [inert],
    upkeep: inert,
    retention: inert,
    programmes: inert,
    huddleCompletions: completion,
    compilation: inert,
    catalogue: inert,
    markers: inert,
    sessions: inert,
    controls,
    notebooks: inert,
    notifications: inert,
    cleanup: inert,
    connections: {
      pause: () => connections.pause(),
      controllerIdentity: () => ({ id: 'fixture', epoch: 1 }),
    },
    reconciler: inert,
    refreshAccounts: () => {},
  });
  const pending = pause();
  await vi.waitFor(() => expect(() => completion.assertOpen()).toThrow('maintenance'));
  controls.assertOpen();
  connections.assertOpen();
  endDelivery();
  const held = await pending;
  expect(() => connections.assertOpen()).toThrow('maintenance');
  held.release();
  completion.assertOpen();
  controls.assertOpen();
  connections.assertOpen();
});

it('drains an automatic account switch before pausing the session service it calls', async () => {
  const autoContinue = new HostAdmission(),
    sessions = new HostAdmission();
  const endSwitch = autoContinue.enter();
  const inert = { pause: () => ({ drain: async () => {}, release: () => {} }) };
  const pause = daemonUpdatePause({
    clients: [inert],
    upkeep: inert,
    retention: inert,
    programmes: inert,
    autoContinue,
    compilation: inert,
    catalogue: inert,
    markers: inert,
    sessions,
    controls: inert,
    notebooks: inert,
    notifications: inert,
    cleanup: inert,
    connections: { ...inert, controllerIdentity: () => ({ id: 'fixture', epoch: 1 }) },
    reconciler: inert,
    refreshAccounts: () => {},
  });
  const pending = pause();
  await vi.waitFor(() => expect(() => autoContinue.assertOpen()).toThrow('maintenance'));
  sessions.assertOpen();
  endSwitch();
  const held = await pending;
  expect(() => sessions.assertOpen()).toThrow('maintenance');
  held.release();
  autoContinue.assertOpen();
  sessions.assertOpen();
});

it('leaves history imports running through a release collection pause, and pauses them for updates', async () => {
  // Release collection runs every 30 minutes off Windows. An import creates no
  // release reference, so its pause must not end a running upload or import.
  const history = new HostAdmission();
  const inert = { pause: () => ({ drain: async () => {}, release: () => {} }) };
  const participants = {
    history,
    upkeep: inert,
    retention: inert,
    programmes: inert,
    compilation: inert,
    catalogue: inert,
    markers: inert,
    sessions: inert,
    controls: inert,
    notebooks: inert,
    notifications: inert,
    cleanup: inert,
    connections: { ...inert, controllerIdentity: () => ({ id: 'fixture', epoch: 1 }) },
    reconciler: inert,
    refreshAccounts: () => {},
  };
  const collection = await releaseCollectionPause({ ...participants, clients: [inert] })();
  history.assertOpen();
  collection.release();
  const update = await daemonUpdatePause({ ...participants, clients: [inert] })();
  expect(() => history.assertOpen()).toThrow('maintenance');
  update.release();
  history.assertOpen();
});

it('leaves the history index building through a release collection pause, and pauses it after imports for updates (M8b)', async () => {
  const order: string[] = [];
  const recorded = (name: string) => ({
    pause: () => {
      order.push(`pause:${name}`);
      return { drain: async () => {}, release: () => order.push(`release:${name}`) };
    },
  });
  const inert = { pause: () => ({ drain: async () => {}, release: () => {} }) };
  const participants = {
    history: recorded('history'),
    historyIndex: recorded('index'),
    upkeep: inert,
    retention: inert,
    programmes: recorded('programmes'),
    compilation: inert,
    catalogue: inert,
    markers: inert,
    sessions: inert,
    controls: inert,
    notebooks: inert,
    notifications: inert,
    cleanup: inert,
    connections: { ...inert, controllerIdentity: () => ({ id: 'fixture', epoch: 1 }) },
    reconciler: inert,
    refreshAccounts: () => {},
  };
  const collection = await releaseCollectionPause({ ...participants, clients: [inert] })();
  collection.release();
  expect(order).toEqual(['pause:programmes', 'release:programmes']);
  order.length = 0;
  const update = await daemonUpdatePause({ ...participants, clients: [inert] })();
  update.release();
  expect(order).toEqual([
    'pause:history',
    'pause:index',
    'pause:programmes',
    'release:programmes',
    'release:index',
    'release:history',
  ]);
});

it('pauses searches between imports and the index for updates, never for release collection (M9a)', async () => {
  // A search must not open the index after the index's own pause gave its threads up.
  const order: string[] = [];
  const recorded = (name: string) => ({
    pause: () => {
      order.push(`pause:${name}`);
      return { drain: async () => {}, release: () => order.push(`release:${name}`) };
    },
  });
  const inert = { pause: () => ({ drain: async () => {}, release: () => {} }) };
  const participants = {
    history: recorded('history'),
    historySearch: recorded('search'),
    historyIndex: recorded('index'),
    upkeep: inert,
    retention: inert,
    programmes: inert,
    compilation: inert,
    catalogue: inert,
    markers: inert,
    sessions: inert,
    controls: inert,
    notebooks: inert,
    notifications: inert,
    cleanup: inert,
    connections: { ...inert, controllerIdentity: () => ({ id: 'fixture', epoch: 1 }) },
    reconciler: inert,
    refreshAccounts: () => {},
  };
  const collection = await releaseCollectionPause({ ...participants, clients: [inert] })();
  collection.release();
  expect(order).toEqual([]);
  const update = await daemonUpdatePause({ ...participants, clients: [inert] })();
  update.release();
  expect(order).toEqual([
    'pause:history',
    'pause:search',
    'pause:index',
    'release:index',
    'release:search',
    'release:history',
  ]);
});

it('tells long admitted work to stop for an update pause, never for release collection (X3 review)', async () => {
  // A deleted profile's folder removal listens to this signal.
  const admission = new HostAdmission();
  const inert = { pause: () => ({ drain: async () => {}, release: () => {} }) };
  const participants = {
    upkeep: inert,
    retention: inert,
    programmes: inert,
    compilation: inert,
    catalogue: inert,
    markers: inert,
    sessions: inert,
    controls: inert,
    notebooks: inert,
    notifications: inert,
    cleanup: inert,
    connections: { ...inert, controllerIdentity: () => ({ id: 'fixture', epoch: 1 }) },
    reconciler: inert,
    refreshAccounts: () => {},
  };
  const collection = await releaseCollectionPause({ ...participants, clients: [admission] })();
  expect(admission.draining().aborted).toBe(false);
  collection.release();
  const update = await daemonUpdatePause({
    ...participants,
    clients: [stoppingLongWork(admission)],
  })();
  expect(admission.draining().aborted).toBe(true);
  update.release();
  expect(admission.draining().aborted).toBe(false);
});

it('pauses and drains history route writes after the reconciler, for updates and release collection (M12a)', async () => {
  // Route writes are the last writers: the reconciler's own attach and retire queue them.
  const order: string[] = [];
  const recorded = (name: string) => ({
    pause: () => {
      order.push(`pause:${name}`);
      return {
        drain: async () => {
          order.push(`drain:${name}`);
        },
        release: () => order.push(`release:${name}`),
      };
    },
  });
  const inert = { pause: () => ({ drain: async () => {}, release: () => {} }) };
  const participants = {
    upkeep: inert,
    retention: inert,
    programmes: inert,
    compilation: inert,
    catalogue: inert,
    markers: inert,
    sessions: inert,
    controls: inert,
    notebooks: inert,
    notifications: inert,
    cleanup: inert,
    connections: { ...inert, controllerIdentity: () => ({ id: 'fixture', epoch: 1 }) },
    reconciler: recorded('reconciler'),
    historyGrants: recorded('grants'),
    refreshAccounts: () => {},
  };
  const expected = [
    'pause:reconciler',
    'drain:reconciler',
    'pause:grants',
    'drain:grants',
    'release:grants',
    'release:reconciler',
  ];
  const update = await daemonUpdatePause({ ...participants, clients: [inert] })();
  update.release();
  expect(order).toEqual(expected);
  order.length = 0;
  const collection = await releaseCollectionPause({ ...participants, clients: [inert] })();
  collection.release();
  expect(order).toEqual(expected);
});

it('pauses and drains peer route writes beside the history ones, for updates and release collection (peer agents X10)', async () => {
  // Peer route writes are queued by the same attach and retire, so they share the last stage.
  const order: string[] = [];
  const recorded = (name: string) => ({
    pause: () => {
      order.push(`pause:${name}`);
      return {
        drain: async () => {
          order.push(`drain:${name}`);
        },
        release: () => order.push(`release:${name}`),
      };
    },
  });
  const inert = { pause: () => ({ drain: async () => {}, release: () => {} }) };
  const participants = {
    upkeep: inert,
    retention: inert,
    programmes: inert,
    compilation: inert,
    catalogue: inert,
    markers: inert,
    sessions: inert,
    controls: inert,
    notebooks: inert,
    notifications: inert,
    cleanup: inert,
    connections: { ...inert, controllerIdentity: () => ({ id: 'fixture', epoch: 1 }) },
    reconciler: recorded('reconciler'),
    historyGrants: recorded('grants'),
    peerGrants: recorded('peers'),
    refreshAccounts: () => {},
  };
  for (const pause of [daemonUpdatePause, releaseCollectionPause]) {
    order.length = 0;
    const held = await pause({ ...participants, clients: [inert] })();
    held.release();
    // Both start only once the reconciler has drained, and both release before it.
    expect(order.slice(0, 2)).toEqual(['pause:reconciler', 'drain:reconciler']);
    expect(order.at(-1)).toBe('release:reconciler');
    const last = order.slice(2, -1);
    expect([...last].sort()).toEqual(
      [
        'pause:grants',
        'drain:grants',
        'release:grants',
        'pause:peers',
        'drain:peers',
        'release:peers',
      ].sort(),
    );
    expect(last.indexOf('drain:peers')).toBeGreaterThan(last.indexOf('pause:peers'));
    expect(last.indexOf('release:peers')).toBeGreaterThan(last.indexOf('drain:peers'));
  }
  // Without history grants the peer grants still pause last.
  order.length = 0;
  const { historyGrants: _history, ...peersOnly } = participants;
  (await daemonUpdatePause({ ...peersOnly, clients: [inert] })()).release();
  expect(order).toEqual([
    'pause:reconciler',
    'drain:reconciler',
    'pause:peers',
    'drain:peers',
    'release:peers',
    'release:reconciler',
  ]);
});

it('pauses continues before the imports and the launcher for updates, never for release collection (M16c)', async () => {
  // A continue calls the session service, so it pauses before it, and its
  // build ends through its own cancel before the imports' pause.
  const order: string[] = [];
  const recorded = (name: string) => ({
    pause: () => {
      order.push(`pause:${name}`);
      return { drain: async () => {}, release: () => order.push(`release:${name}`) };
    },
  });
  const inert = { pause: () => ({ drain: async () => {}, release: () => {} }) };
  const participants = {
    historyContinues: recorded('continues'),
    history: recorded('history'),
    upkeep: inert,
    retention: inert,
    programmes: inert,
    compilation: inert,
    catalogue: inert,
    markers: inert,
    launcher: recorded('launcher'),
    sessions: recorded('sessions'),
    controls: inert,
    notebooks: inert,
    notifications: inert,
    cleanup: inert,
    connections: { ...inert, controllerIdentity: () => ({ id: 'fixture', epoch: 1 }) },
    reconciler: inert,
    refreshAccounts: () => {},
  };
  const collection = await releaseCollectionPause({ ...participants, clients: [inert] })();
  collection.release();
  expect(order).not.toContain('pause:continues');
  expect(order).not.toContain('pause:history');
  order.length = 0;
  const update = await daemonUpdatePause({ ...participants, clients: [inert] })();
  update.release();
  const paused = order.filter((entry) => entry.startsWith('pause:'));
  expect(paused.indexOf('pause:continues')).toBe(0);
  expect(paused.indexOf('pause:continues')).toBeLessThan(paused.indexOf('pause:history'));
  expect(paused.indexOf('pause:history')).toBeLessThan(paused.indexOf('pause:launcher'));
  expect(paused.indexOf('pause:launcher')).toBeLessThan(paused.indexOf('pause:sessions'));
  expect(order.at(-1)).toBe('release:continues');
});
