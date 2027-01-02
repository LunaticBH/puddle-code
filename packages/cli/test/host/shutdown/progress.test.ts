import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { FrontendShutdownReview } from '@puddle/shared';
import {
  servicesProgress,
  sessionsProgress,
  servicesNotStarted,
} from '../../../src/lib/host/shutdown/progress.js';
import { preflightRefusal, refineReview } from '../../../src/lib/host/shutdown/review.js';
import { servicesResult } from '../../helpers/frontend-shutdown.js';

const id = randomUUID();
const base = {
  attempt_id: id,
  phase: 'stopping_connector' as const,
  stopped: [{ what: 'session' as const, session_id: randomUUID() }],
  not_stopped: [],
};

describe('sessions progress', () => {
  it('shows owners still in hand in neither list until the loop ends', () => {
    const [a, b, c] = [randomUUID(), randomUUID(), randomUUID()];
    const owners = [
      { session_id: a, outcome: 'stopped' as const, reason: null },
      { session_id: b, outcome: 'started' as const, reason: null },
      { session_id: c, outcome: 'planned' as const, reason: null },
    ];
    expect(sessionsProgress({ attempt_id: id, phase: 'stopping', owners })).toEqual({
      attempt_id: id,
      phase: 'stopping_sessions',
      stopped: [{ what: 'session', session_id: a }],
      not_stopped: [],
    });
    // After an abandon the owners never reached were left running.
    expect(sessionsProgress({ attempt_id: id, phase: 'incomplete', owners }).not_stopped).toEqual([
      { what: 'session', session_id: b, reason: 'changed' },
      { what: 'session', session_id: c, reason: 'changed' },
    ]);
  });
});

describe('services progress', () => {
  it('names a stopped connector beside a daemon whose stop is unconfirmed', () => {
    const result = servicesResult(id, {
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'started' },
        { name: 'restore-connector', state: 'planned' },
      ],
      daemon: 'unconfirmed',
    });
    expect(servicesProgress(base, result, false)).toMatchObject({
      phase: 'incomplete',
      stopped: [...base.stopped, { what: 'connector' }],
      not_stopped: [{ what: 'daemon', reason: 'service_unconfirmed' }],
    });
    expect(servicesProgress(base, result, true).not_stopped).toEqual([
      { what: 'daemon', reason: 'service_reply_lost' },
    ]);
  });

  it('marks the restore of a connector stopped beside a running daemon as pending', () => {
    const unconfirmed = servicesResult(id, {
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'started' },
        { name: 'restore-connector', state: 'planned' },
      ],
      daemon: 'unconfirmed',
    });
    // No start follows while the daemon runs: remote access stays off, and the result says so.
    expect(servicesProgress(base, unconfirmed, true).connector_restore).toBe('pending');
    // A daemon proven stopped is restored by the next start, as the dialog already promises.
    expect(servicesProgress(base, servicesResult(id), false)).not.toHaveProperty(
      'connector_restore',
    );
    // A restore the helper already attempted is not pending again.
    const attempted = servicesResult(id, {
      ...unconfirmed,
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'started' },
        { name: 'restore-connector', state: 'started' },
      ],
    });
    expect(servicesProgress(base, attempted, true)).not.toHaveProperty('connector_restore');
  });

  it('keeps the daemon running when the connector did not confirm, and says why once', () => {
    const result = servicesResult(id, {
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'planned' },
        { name: 'restore-connector', state: 'planned' },
      ],
      connector: 'unconfirmed',
      daemon: 'running',
    });
    expect(servicesProgress(base, result, false)).toMatchObject({
      phase: 'incomplete',
      stopped: base.stopped,
      not_stopped: [{ what: 'connector', reason: 'service_unconfirmed' }],
    });
  });

  it('reports a connector restored at once as nothing stopped', () => {
    const result = servicesResult(id, {
      actions: [
        { name: 'stop-connector', state: 'finished' },
        { name: 'stop-daemon', state: 'skipped' },
        { name: 'restore-connector', state: 'finished' },
      ],
      connector: 'running',
      daemon: 'running',
    });
    expect(servicesProgress(base, result, false)).toMatchObject({
      phase: 'incomplete',
      not_stopped: [{ what: 'daemon', reason: 'changed' }],
    });
  });

  it('maps a refusal before anything stopped and an unanswered helper', () => {
    const refused = servicesResult(id, {
      refusal: 'service_unknown',
      journal: 'absent',
      actions: [],
      daemon: 'unknown',
    });
    expect(servicesProgress(base, refused, false).not_stopped).toEqual([
      { what: 'daemon', reason: 'unavailable' },
    ]);
    expect(servicesProgress(base, null, true)).toMatchObject({
      phase: 'incomplete',
      not_stopped: [{ what: 'daemon', reason: 'service_reply_lost' }],
    });
    expect(servicesNotStarted(base, 'changed').phase).toBe('incomplete');
  });

  it('reports a host without a connector as stopped with the daemon alone', () => {
    const result = servicesResult(id, {
      actions: [{ name: 'stop-daemon', state: 'finished' }],
      connector: 'absent',
    });
    expect(servicesProgress(base, result, false)).toEqual({
      ...base,
      phase: 'stopped',
      stopped: [...base.stopped, { what: 'daemon' }],
    });
  });
});

describe('review refinement', () => {
  const review = (daemon_stop: FrontendShutdownReview['daemon_stop']): FrontendShutdownReview => ({
    availability: 'ready',
    refusal: null,
    pending_attempt_id: null,
    review_id: randomUUID(),
    fingerprint: 'f',
    owners: [],
    daemon_work: { kernels: 0, programmes: 0, compilations: 0, terminals: 0 },
    supervisor: 'systemd',
    connector: 'absent',
    daemon_stop,
  });

  it('accepts unsupported supervision only for an attached daemon', () => {
    const nohup = servicesResult(id, { refusal: 'unsupported_supervision', journal: 'absent' });
    expect(preflightRefusal(nohup, 'attached')).toBeNull();
    expect(preflightRefusal(nohup, 'service')).toBe('unsupported_supervision');
    for (const refusal of ['update_in_progress', 'busy', 'removal_in_progress'] as const)
      expect(preflightRefusal(servicesResult(id, { refusal }), 'attached')).toBe(refusal);
    expect(preflightRefusal(servicesResult(id, { refusal: 'attempt_exists' }), 'service')).toBe(
      'busy',
    );
    expect(refineReview(review('service'), nohup).daemon_stop).toBe('unsupported');
    expect(refineReview(review('attached'), nohup).daemon_stop).toBe('attached');
  });

  it('says what starts Puddle again on Windows, from the helper alone', () => {
    const windows = (fields: Parameters<typeof servicesResult>[1]) =>
      servicesResult(id, {
        journal: 'absent',
        actions: [
          { name: 'stop-daemon', state: 'planned' },
          { name: 'stop-supervisor', state: 'planned' },
        ],
        connector: 'absent',
        daemon: 'running',
        ...fields,
      });
    expect(refineReview(review('windows'), windows({ supervisor: 'windows_task' }))).toMatchObject({
      daemon_stop: 'windows',
      windows_start: 'sign_in',
    });
    expect(
      refineReview(review('windows'), windows({ supervisor: 'windows_detached' })),
    ).toMatchObject({ daemon_stop: 'windows', windows_start: 'launch' });
    // A Windows refusal hides the stop, and says nothing about a start.
    for (const refused of [
      windows({ supervisor: 'windows_task', refusal: 'unsupported_supervision' }),
      windows({ supervisor: 'windows_task', refusal: 'service_unknown' }),
      // A helper that reads no Windows marker cannot stop this host.
      windows({ supervisor: 'unknown' }),
      windows({ supervisor: 'systemd' }),
    ]) {
      const refined = refineReview(review('windows'), refused);
      expect(refined.daemon_stop).toBe('unsupported');
      expect(refined).not.toHaveProperty('windows_start');
    }
    expect(preflightRefusal(windows({ supervisor: 'nohup' }), 'windows')).toBe(
      'unsupported_supervision',
    );
    expect(preflightRefusal(windows({ supervisor: 'windows_detached' }), 'windows')).toBeNull();
    // Another host never gains the Windows field.
    expect(refineReview(review('service'), servicesResult(id))).not.toHaveProperty('windows_start');
  });

  it('never shows a Windows connector the supervisor does not stop as one it stops (P5c)', () => {
    const windows = (stopConnector: boolean) =>
      servicesResult(id, {
        journal: 'absent',
        supervisor: 'windows_task',
        actions: [
          ...(stopConnector
            ? [{ name: 'stop-connector' as const, state: 'planned' as const }]
            : []),
          { name: 'stop-daemon', state: 'planned' },
          { name: 'stop-supervisor', state: 'planned' },
        ],
        connector: 'running',
        daemon: 'running',
      });
    // The supervisor parents it: the dialog shows its Remote access step.
    const supervised = refineReview(review('windows'), windows(true));
    expect(supervised.connector).toBe('running');
    expect(supervised).not.toHaveProperty('connector_kept');
    // Another process serves the remote pipe: nothing stops it, and the dialog says it keeps
    // running (fork 75), as on a nohup host.
    const kept = refineReview(review('windows'), windows(false));
    expect(kept).toMatchObject({ connector: 'running', connector_kept: true });
    // A POSIX service host keeps the helper's reading, and never gains the field.
    const service = refineReview(review('service'), servicesResult(id, { connector: 'running' }));
    expect(service.connector).toBe('running');
    expect(service).not.toHaveProperty('connector_kept');
  });
});

describe('Windows services progress', () => {
  const windows = (
    actions: Array<[string, 'planned' | 'started' | 'finished' | 'skipped']>,
    fields: Parameters<typeof servicesResult>[1] = {},
  ) =>
    servicesResult(id, {
      supervisor: 'windows_task',
      actions: actions.map(([name, state]) => ({
        name: name as 'stop-daemon',
        state,
      })),
      connector: 'absent',
      ...fields,
    });

  it('is stopped once the daemon and the supervisor are both proven gone', () => {
    const result = windows([
      ['stop-daemon', 'finished'],
      ['stop-supervisor', 'finished'],
    ]);
    expect(servicesProgress(base, result, false)).toEqual({
      ...base,
      phase: 'stopped',
      stopped: [...base.stopped, { what: 'daemon' }],
    });
  });

  it('is incomplete with the daemon stopped when the supervisor did not exit', () => {
    for (const [state, lost] of [
      ['started', false],
      ['started', true],
      // Its own check refused the send: the supervisor was never asked.
      ['planned', false],
    ] as const) {
      const result = windows([
        ['stop-connector', 'finished'],
        ['stop-daemon', 'finished'],
        ['stop-supervisor', state],
      ]);
      const progress = servicesProgress(base, { ...result, connector: 'stopped' }, lost);
      expect(progress).toEqual({
        ...base,
        phase: 'incomplete',
        stopped: [...base.stopped, { what: 'connector' }, { what: 'daemon' }],
        not_stopped: [],
      });
    }
  });

  it('never lists the supervisor while the daemon was not proven stopped', () => {
    const result = windows(
      [
        ['stop-daemon', 'started'],
        ['stop-supervisor', 'planned'],
      ],
      { daemon: 'unconfirmed' },
    );
    expect(servicesProgress(base, result, true)).toMatchObject({
      phase: 'incomplete',
      stopped: base.stopped,
      not_stopped: [{ what: 'daemon', reason: 'service_reply_lost' }],
    });
  });
});
