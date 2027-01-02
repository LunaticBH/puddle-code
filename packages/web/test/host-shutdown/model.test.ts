import { describe, expect, it } from 'vitest';
import {
  HOST_SHUTDOWN_FEATURE,
  hostShutdownOwnerReasonSchema,
  sessionSchema,
  type FrontendShutdownProgress,
  type HostShutdownOwner,
  type PeerProtocol,
  type Session,
} from '@puddle/shared';
import {
  cachedInventory,
  consentedSessions,
  reviewedInventory,
  type InventoryNames,
} from '../../src/features/host-shutdown/inventory';
import {
  COPY,
  alsoStopsLines,
  connectorStep,
  daemonWorkLine,
  refusalLine,
  serviceLine,
  shutdownDescription,
  startFailedLine,
  supervisionLine,
  supervisionPlaceholder,
  survivorLine,
  windowsNote,
} from '../../src/features/host-shutdown/copy';
import {
  shutdownOutcome,
  shutdownSteps,
  stoppedLine,
} from '../../src/features/host-shutdown/progress';
import { cachedRefusal, shutdownOffered } from '../../src/features/host-shutdown/offer';

import { forkPeer } from '../../../shared/test/helpers/version';
const ME = '0000000001';
const OTHER = '0000000009';
const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

function session(n: number, fields: Partial<Session>): Session {
  return sessionSchema.parse({
    id: id(n),
    project_id: '0000000002',
    account_id: null,
    worktree_path: '/w',
    base_branch: 'main',
    branch: 'main',
    separate_branch: false,
    kind: 'agent',
    agent_type: 'claude-code',
    agent_session_ref: null,
    title: `Session ${n}`,
    status: 'waiting_input',
    skip_permissions: false,
    created_at: '2026-12-08T00:00:00.000Z',
    updated_at: '2026-12-08T00:00:00.000Z',
    last_activity_at: '2026-12-08T00:00:00.000Z',
    ...fields,
  });
}

const names: InventoryNames = {
  currentProfile: ME,
  session: (sessionId) => (sessionId === id(99) ? null : `Name ${sessionId.slice(-2)}`),
  project: (projectId) =>
    projectId === '0000000002'
      ? { name: 'puddle', profile: ME }
      : projectId === '0000000003'
        ? { name: 'website', profile: OTHER }
        : null,
  profile: (profileId) => (profileId === OTHER ? 'Work' : profileId === ME ? 'Preview' : null),
};

function owner(n: number, fields: Partial<HostShutdownOwner>): HostShutdownOwner {
  return {
    session_id: id(n),
    profile_id: ME,
    project_id: '0000000002',
    kind: 'agent',
    title: `Owner ${n}`,
    status: 'waiting_input',
    working: false,
    agent_hint: null,
    huddle_lifecycle: null,
    blocker: null,
    ...fields,
  };
}

describe('the dialog opens from the window’s cached sessions', () => {
  it('names working agents, terminals with an agent hint, and the rest, reading nothing', () => {
    const inventory = cachedInventory(
      [
        session(1, { status: 'running' }),
        session(2, { status: 'starting' }),
        session(3, { status: 'waiting_input' }),
        session(4, { kind: 'terminal', agent_type: null, detected_agent_type: 'codex' }),
        session(5, { kind: 'terminal', agent_type: null, status: 'running' }),
        session(6, { kind: 'huddle', agent_type: null, status: 'running' }),
        session(7, { status: 'exited' }),
        session(8, { status: 'interrupted' }),
        session(10, { status: 'archived' }),
        session(11, { project_id: '0000000003', status: 'waiting_input' }),
        session(12, { project_id: '0000000004', kind: 'terminal', agent_type: null }),
        // Another profile's working agent is still the one question.
        session(13, { project_id: '0000000003', status: 'running' }),
      ],
      names,
    );
    expect(inventory.workingAgents.map((row) => row.id)).toEqual([id(1), id(2), id(13)]);
    expect(inventory.workingTerminals.map((row) => row.id)).toEqual([id(4)]);
    expect(inventory.running.map((row) => row.id)).toEqual([id(3), id(5), id(6)]);
    expect(inventory.others).toEqual([
      {
        profile: 'Work',
        rows: [{ id: id(11), name: 'Name 11', project: 'website', kind: 'agent', note: null }],
      },
      {
        profile: 'Other profiles',
        rows: [{ id: id(12), name: 'Name 12', project: null, kind: 'terminal', note: null }],
      },
    ]);
    expect(inventory.terminals).toBe(true);
    expect(inventory.empty).toBe(false);
    expect(inventory.workingAgents[0]).toEqual({
      id: id(1),
      name: 'Name 01',
      project: 'puddle',
      kind: 'agent',
      note: null,
    });
  });

  it('says nothing is running when no session is live', () => {
    const inventory = cachedInventory([session(1, { status: 'exited' })], names);
    expect(inventory.empty).toBe(true);
    expect(inventory.terminals).toBe(false);
    expect(cachedInventory(undefined, names).empty).toBe(true);
  });
});

describe('the review refines the dialog in place', () => {
  it('consents to exactly the working sessions it shows, with notes for the rest', () => {
    const inventory = reviewedInventory(
      [
        owner(6, { kind: 'huddle', huddle_lifecycle: 'armed' }),
        owner(1, { status: 'running', working: true }),
        owner(4, { kind: 'terminal', working: true, agent_hint: 'claude-code' }),
        owner(3, { blocker: 'unsaved' }),
        owner(11, { profile_id: OTHER, project_id: '0000000003' }),
        owner(99, { title: 'From the daemon' }),
      ],
      names,
    );
    expect(consentedSessions(inventory)).toEqual([id(1), id(4)]);
    expect(inventory.running).toEqual([
      {
        id: id(6),
        name: 'Name 06',
        project: 'puddle',
        kind: 'huddle',
        note: 'armed: its triggers stop firing',
      },
      {
        id: id(3),
        name: 'Name 03',
        project: 'puddle',
        kind: 'agent',
        note: 'still saving, left running',
      },
      { id: id(99), name: 'From the daemon', project: 'puddle', kind: 'agent', note: null },
    ]);
    expect(inventory.others).toEqual([
      {
        profile: 'Work',
        rows: [{ id: id(11), name: 'Name 11', project: 'website', kind: 'agent', note: null }],
      },
    ]);
    expect(inventory.terminals).toBe(true);
  });
});

describe('wording', () => {
  it('words every owner reason the daemon can send, and falls back for an unknown one', () => {
    for (const reason of hostShutdownOwnerReasonSchema.options) {
      const line = survivorLine(reason, 'Fix the build');
      expect(line.length, reason).toBeGreaterThan(20);
      expect(line).not.toMatch(/undefined|null/);
    }
    expect(survivorLine('unconsented_work', 'Fix the build')).toBe(
      'Fix the build started working after you reviewed. It was left running.',
    );
    expect(survivorLine('a_reason_from_later', null)).toBe(
      'A session was not stopped. It was left running.',
    );
    expect(serviceLine('daemon', 'a_reason_from_later')).toBe(
      'The daemon was not stopped. It was left running.',
    );
    expect(serviceLine('connector', 'service_reply_lost')).toBe(
      'Remote access: the stop was sent but not confirmed. Puddle will not send it again.',
    );
    expect(refusalLine('something_new')).toBe(
      'Shut down is not available now. Nothing was stopped.',
    );
  });

  it('counts daemon-owned work in one line, or none', () => {
    expect(daemonWorkLine({ kernels: 0, programmes: 0, compilations: 0, terminals: 0 })).toBe(null);
    expect(daemonWorkLine({ kernels: 1, programmes: 0, compilations: 0, terminals: 0 })).toBe(
      '1 notebook kernel is interrupted and not replayed.',
    );
    expect(daemonWorkLine({ kernels: 2, programmes: 1, compilations: 3, terminals: 0 })).toBe(
      '2 notebook kernels, 1 running programme and 3 compilation watches are interrupted and not replayed.',
    );
  });

  it('says how the daemon comes back by supervisor, or nothing until it is known', () => {
    expect(supervisionLine('attached', undefined)).toMatch(/stops with this connection/);
    expect(supervisionLine('service', 'systemd')).toMatch(/next boot or launch/);
    expect(supervisionLine('service', 'launchd')).toMatch(/next login or launch/);
    expect(supervisionLine('service', undefined)).toBeNull();
  });

  it('never promises a start at boot for a daemon no service manager supervises (P4)', () => {
    const line = supervisionLine('detached', 'nohup')!;
    expect(line).toMatch(/next launch/);
    expect(line).not.toMatch(/boot or|at the next boot|login or/);
    // The review's supervisor is not needed to say it.
    expect(supervisionLine('detached', undefined)).toBe(line);
  });

  it('says a connector no service manager supervises keeps running, and gives it no step', () => {
    const work = { kernels: 0, programmes: 0, compilations: 0, terminals: 0 };
    expect(
      alsoStopsLines({ daemon_work: work, connector: 'running', daemon_stop: 'service' }),
    ).toEqual([COPY.connector]);
    expect(
      alsoStopsLines({ daemon_work: work, connector: 'running', daemon_stop: 'detached' }),
    ).toEqual([COPY.connectorKept]);
    expect(COPY.connectorKept).toBe('Remote access was started outside Puddle and keeps running.');
    expect(
      alsoStopsLines({ daemon_work: work, connector: 'absent', daemon_stop: 'detached' }),
    ).toEqual([]);
    expect(
      alsoStopsLines({
        daemon_work: { ...work, kernels: 1 },
        connector: 'stopped',
        daemon_stop: 'service',
      }),
    ).toEqual(['1 notebook kernel is interrupted and not replayed.']);
    expect(connectorStep({ connector: 'running', daemon_stop: 'service' })).toBe(true);
    expect(connectorStep({ connector: 'running', daemon_stop: 'attached' })).toBe(true);
    expect(connectorStep({ connector: 'running', daemon_stop: 'detached' })).toBe(false);
    expect(connectorStep({ connector: 'absent', daemon_stop: 'service' })).toBe(false);
  });

  it('says a Windows connector another process serves keeps running, with no step (fork 75)', () => {
    const work = { kernels: 0, programmes: 0, compilations: 0, terminals: 0 };
    const kept = { connector: 'running', daemon_stop: 'windows', connector_kept: true } as const;
    expect(alsoStopsLines({ daemon_work: work, ...kept })).toEqual([COPY.connectorKept]);
    expect(connectorStep(kept)).toBe(false);
    expect(shutdownDescription('windows', connectorStep(kept))).toBe(
      'Stops every session and the daemon on this computer.',
    );
    // One the supervisor parents is stopped, as before.
    const supervised = { connector: 'running', daemon_stop: 'windows' } as const;
    expect(alsoStopsLines({ daemon_work: work, ...supervised })).toEqual([COPY.connector]);
    expect(connectorStep(supervised)).toBe(true);
  });

  it('names remote access in the description only where Shut down stops it', () => {
    expect(shutdownDescription('service')).toBe(
      'Stops every session, the daemon and remote access on this host.',
    );
    // A host with no service manager leaves remote access running (P4).
    expect(shutdownDescription('detached')).toBe(
      'Stops every session and the daemon on this host.',
    );
    expect(shutdownDescription('detached')).not.toMatch(/remote access/i);
    // Before the status is read, nothing is promised about remote access.
    expect(shutdownDescription(undefined)).not.toMatch(/remote access/i);
  });
});

describe('Windows wording (P5c)', () => {
  it('names this computer, and remote access only when its step exists', () => {
    expect(shutdownDescription('windows')).toBe(
      'Stops every session and the daemon on this computer.',
    );
    expect(shutdownDescription('windows', true)).toBe(
      'Stops every session, the daemon and remote access on this computer.',
    );
    // The other kinds keep their wording whatever the connector.
    expect(shutdownDescription('service', false)).toBe(
      'Stops every session, the daemon and remote access on this host.',
    );
    expect(connectorStep({ connector: 'running', daemon_stop: 'windows' })).toBe(true);
    expect(connectorStep({ connector: 'absent', daemon_stop: 'windows' })).toBe(false);
  });

  it('says what starts Puddle again by what the helper read, or nothing until it is known', () => {
    expect(supervisionLine('windows', 'unknown', 'sign_in')).toBe(
      "Puddle's background supervisor stops too. Puddle starts again when you sign in to Windows, open Puddle or choose Start Puddle.",
    );
    expect(supervisionLine('windows', 'unknown', 'launch')).toBe(
      "Puddle's background supervisor stops too. Nothing starts Puddle again until you open it or choose Start Puddle.",
    );
    expect(supervisionLine('windows', 'unknown', undefined)).toBeNull();
    // The daemon's own review says unknown on Windows: it is never read as systemd's line.
    expect(supervisionLine('windows', 'systemd', undefined)).toBeNull();
    // windows_start means nothing for another kind.
    expect(supervisionLine('service', 'systemd', 'launch')).toMatch(/next boot or launch/);
  });

  it('reserves the longest Afterwards line for the kind, so the review does not move it', () => {
    expect(supervisionPlaceholder('windows')).toBe(
      supervisionLine('windows', 'unknown', 'sign_in'),
    );
    for (const start of ['sign_in', 'launch'] as const)
      expect(supervisionPlaceholder('windows').length).toBeGreaterThanOrEqual(
        supervisionLine('windows', 'unknown', start)!.length,
      );
    expect(supervisionPlaceholder('service')).toBe(supervisionLine('service', 'systemd'));
    expect(supervisionPlaceholder(undefined)).toBe(supervisionLine('service', 'systemd'));
  });

  it('says on Windows only that programs outside the console may keep running', () => {
    expect(windowsNote('windows')).toBe(
      'Programs an agent opened in their own window or in the background may keep running.',
    );
    for (const kind of ['service', 'attached', 'detached', 'unsupported', undefined] as const)
      expect(windowsNote(kind)).toBeNull();
  });

  it('reports a supervisor that did not exit, with the daemon stopped and nothing killed', () => {
    const left = progress({
      phase: 'incomplete',
      stopped: [{ what: 'session', session_id: id(1) }, { what: 'daemon' }],
    });
    expect(shutdownOutcome(left, () => null, false, true)).toEqual({
      view: 'incomplete',
      lines: [
        "The daemon stopped, but Puddle's background supervisor did not exit. Nothing was killed. Signing out of Windows ends it.",
      ],
    });
    // Its connector, once stopped, comes back only when that supervisor next starts.
    expect(
      shutdownOutcome(
        progress({
          phase: 'incomplete',
          stopped: [{ what: 'connector' }, { what: 'daemon' }],
        }),
        () => null,
        true,
        true,
      ),
    ).toEqual({
      view: 'incomplete',
      lines: [
        "The daemon stopped, but Puddle's background supervisor did not exit. Nothing was killed. Signing out of Windows ends it.",
        "Remote access stays off until Puddle's background supervisor next starts.",
      ],
    });
    // A Windows daemon not proven stopped is worded as everywhere else.
    const unconfirmed = progress({
      phase: 'incomplete',
      stopped: [{ what: 'session', session_id: id(1) }],
      not_stopped: [{ what: 'daemon', reason: 'service_unconfirmed' }],
    });
    expect(shutdownOutcome(unconfirmed, () => null, false, true)).toEqual({
      view: 'incomplete',
      lines: ['The daemon was asked to stop but has not confirmed. Puddle will not ask again.'],
    });
    expect(
      shutdownOutcome(
        progress({ phase: 'stopped', stopped: [{ what: 'daemon' }] }),
        () => null,
        false,
        true,
      ),
    ).toEqual({ view: 'stopped', sessions: 0, connector: false });
  });

  it('never sends a failed Start to puddle refresh while the old supervisor may be exiting', () => {
    // puddle refresh meets the same refusal as Start. The refresh ended this window's own
    // frontend before its launch failed, so a second Start here can never work either: only
    // opening Puddle again once the supervisor has gone, or signing out, brings it back.
    expect(startFailedLine(true)).toBe(
      'Puddle did not start. Its old background supervisor may still be exiting. Wait a moment, then open Puddle again. If it still does not start, sign out of Windows and back in, then open Puddle.',
    );
    expect(startFailedLine(true)).not.toMatch(/puddle refresh|Start Puddle/);
    expect(startFailedLine(false)).toBe('Puddle did not start. Run puddle refresh in a terminal.');
  });
});

const progress = (fields: Partial<FrontendShutdownProgress>): FrontendShutdownProgress => ({
  attempt_id: id(50),
  phase: 'stopping_sessions',
  stopped: [],
  not_stopped: [],
  ...fields,
});

describe('progress', () => {
  it('ticks Sessions, Remote access and Daemon as each completes', () => {
    const states = (phase: FrontendShutdownProgress['phase'], connector = true) =>
      shutdownSteps(phase, connector).map((step) => `${step.label}:${step.state}`);
    expect(states('checking')).toEqual([
      'Sessions:active',
      'Remote access:waiting',
      'Daemon:waiting',
    ]);
    expect(states('stopping_connector')).toEqual([
      'Sessions:done',
      'Remote access:active',
      'Daemon:waiting',
    ]);
    expect(states('stopping_daemon', false)).toEqual(['Sessions:done', 'Daemon:active']);
    expect(states('stopped')).toEqual(['Sessions:done', 'Remote access:done', 'Daemon:done']);
  });

  it('names each survivor and keeps the services running and visible', () => {
    const outcome = shutdownOutcome(
      progress({
        phase: 'incomplete',
        stopped: [{ what: 'session', session_id: id(1) }],
        not_stopped: [
          { what: 'session', session_id: id(3), reason: 'unconsented_work' },
          { what: 'session', session_id: id(4), reason: 'stop_unconfirmed' },
        ],
      }),
      (sessionId) => (sessionId === id(3) ? 'Fix the build' : null),
      true,
    );
    expect(outcome).toEqual({
      view: 'incomplete',
      lines: [
        'Fix the build started working after you reviewed. It was left running.',
        'A session was asked to stop but has not confirmed. Its conversation is saved. Check it, then shut down again.',
        COPY.neverKilled,
        COPY.servicesKept,
      ],
    });
  });

  it('says remote access stays off when the daemon stop was sent but not confirmed', () => {
    const outcome = shutdownOutcome(
      progress({
        phase: 'incomplete',
        stopped: [{ what: 'session', session_id: id(1) }, { what: 'connector' }],
        not_stopped: [{ what: 'daemon', reason: 'service_reply_lost' }],
        connector_restore: 'pending',
      }),
      () => null,
      true,
    );
    expect(outcome).toEqual({
      view: 'incomplete',
      lines: [
        'The daemon: the stop was sent but not confirmed. Puddle will not send it again.',
        'Remote access was stopped and stays off until Puddle is next started after a shut down, or the host restarts.',
      ],
    });
  });

  it('keeps the daemon visible when the connector stopped and the daemon stop was never sent', () => {
    const outcome = shutdownOutcome(
      progress({
        phase: 'incomplete',
        stopped: [{ what: 'connector' }],
        not_stopped: [{ what: 'daemon', reason: 'changed' }],
      }),
      () => null,
      true,
    );
    expect(outcome.view === 'incomplete' && outcome.lines.at(-1)).toBe(COPY.daemonKept);
  });

  it('names no remote access on a host that has none', () => {
    const outcome = shutdownOutcome(
      progress({
        phase: 'incomplete',
        stopped: [{ what: 'session', session_id: id(1) }],
        not_stopped: [{ what: 'session', session_id: id(3), reason: 'unconsented_work' }],
      }),
      () => null,
      false,
    );
    expect(outcome).toEqual({
      view: 'incomplete',
      lines: [
        'A session started working after you reviewed. It was left running.',
        COPY.neverKilled,
        COPY.daemonKept,
      ],
    });
  });

  it('reports a refusal, a stop and the steps still running', () => {
    expect(
      shutdownOutcome(
        progress({ phase: 'refused', not_stopped: [{ what: 'daemon', reason: 'busy' }] }),
        () => null,
        true,
      ),
    ).toEqual({ view: 'refused', line: 'Puddle is preparing an update. Try again shortly.' });
    expect(
      shutdownOutcome(
        progress({
          phase: 'stopped',
          stopped: [
            { what: 'session', session_id: id(1) },
            { what: 'session', session_id: id(2) },
            { what: 'connector' },
            { what: 'daemon' },
          ],
        }),
        () => null,
        true,
      ),
    ).toEqual({ view: 'stopped', sessions: 2, connector: true });
    expect(shutdownOutcome(progress({ phase: 'stopping_daemon' }), () => null, true)).toEqual({
      view: 'stopping',
    });
    expect(stoppedLine(2, true)).toBe('Stopped 2 sessions, remote access and the daemon.');
    expect(stoppedLine(0, false)).toBe('Stopped the daemon.');
  });
});

describe('where it is offered', () => {
  const at = forkPeer(HOST_SHUTDOWN_FEATURE.fork);
  it('offers it only locally, at the feature floor, where the frontend can stop the daemon', () => {
    expect(HOST_SHUTDOWN_FEATURE).toEqual({ fork: 67 });
    const offered = (fields: Partial<Parameters<typeof shutdownOffered>[0]>) =>
      shutdownOffered({
        remote: false,
        protocol: at,
        status: { daemon_stop: 'service' },
        stopped: false,
        ...fields,
      });
    expect(offered({})).toBe(true);
    // A window already showing Puddle stopped offers Start Puddle, not another review.
    expect(offered({ stopped: true })).toBe(false);
    expect(offered({ status: { daemon_stop: 'attached' } })).toBe(true);
    // A nohup host's daemon is stopped by its own exit (P4).
    expect(offered({ status: { daemon_stop: 'detached' } })).toBe(true);
    expect(offered({ remote: true })).toBe(false);
    expect(offered({ protocol: forkPeer(66) })).toBe(false);
    expect(offered({ protocol: undefined })).toBe(false);
    // none hosts, and a frontend older than the capability.
    expect(offered({ status: { daemon_stop: 'unsupported' } })).toBe(false);
    expect(offered({ status: {} })).toBe(false);
    expect(offered({ status: undefined })).toBe(false);
  });

  it('offers a Windows stop only from the Windows floor (P5c)', () => {
    const offered = (protocol: PeerProtocol) =>
      shutdownOffered({
        remote: false,
        protocol,
        status: { daemon_stop: 'windows' },
        stopped: false,
      });
    expect(offered(forkPeer(74))).toBe(true);
    expect(offered(forkPeer(73))).toBe(false);
    expect(
      shutdownOffered({
        remote: true,
        protocol: forkPeer(74),
        status: { daemon_stop: 'windows' },
        stopped: false,
      }),
    ).toBe(false);
  });

  it('refuses at once only for a dispatched update that has not ended', () => {
    const status = (dispatched: boolean, phase: string) => ({
      result: {
        ok: true as const,
        operation: {
          id: id(70),
          revision: 1,
          created_at: '2026-12-08T00:00:00.000Z',
          updated_at: '2026-12-08T00:00:00.000Z',
          phase,
          targets: { daemon: true, runtime: false },
          staged: true,
          dispatched,
          message: null,
        },
      },
    });
    expect(cachedRefusal(status(true, 'applying') as never)).toBe('update_in_progress');
    expect(cachedRefusal(status(false, 'approved') as never)).toBeNull();
    expect(cachedRefusal(status(true, 'complete') as never)).toBeNull();
    expect(cachedRefusal(undefined)).toBeNull();
  });
});
