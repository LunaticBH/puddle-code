import {
  frontendShutdownProgressSchema,
  type FrontendShutdownProgress,
  type HostShutdownAttempt,
  type HostShutdownServicesResult,
} from '@puddle/shared';

type Progress = FrontendShutdownProgress;
type Reason = Progress['not_stopped'][number]['reason'];

export const checkingProgress = (attempt_id: string): Progress => ({
  attempt_id,
  phase: 'checking',
  stopped: [],
  not_stopped: [],
});

/** Why the helper refused, in the words the dialog knows. Nothing was stopped. */
export function helperRefusalReason(
  refusal: NonNullable<HostShutdownServicesResult['refusal']>,
): Reason {
  switch (refusal) {
    case 'service_unknown':
      return 'unavailable';
    case 'attempt_exists':
      return 'busy';
    default:
      return refusal;
  }
}

export const refusedProgress = (attempt_id: string, reason: Reason): Progress =>
  frontendShutdownProgressSchema.parse({
    attempt_id,
    phase: 'refused',
    stopped: [],
    not_stopped: [{ what: 'daemon', reason }],
  });

/** The daemon's attempt as the dialog shows it. Owners still in hand are neither list. */
export function sessionsProgress(attempt: HostShutdownAttempt): Progress {
  return frontendShutdownProgressSchema.parse({
    attempt_id: attempt.attempt_id,
    phase:
      attempt.phase === 'stopping'
        ? 'stopping_sessions'
        : attempt.phase === 'incomplete'
          ? 'incomplete'
          : 'stopping_connector',
    stopped: attempt.owners
      .filter((owner) => owner.outcome === 'stopped')
      .map((owner) => ({ what: 'session', session_id: owner.session_id })),
    not_stopped: attempt.owners
      // An owner the loop never reached, after an abandon, was left as it was.
      .filter(
        (owner) =>
          owner.outcome === 'not_stopped' ||
          (attempt.phase === 'incomplete' && owner.outcome !== 'stopped'),
      )
      .map((owner) => ({
        what: 'session',
        session_id: owner.session_id,
        reason: owner.reason ?? 'changed',
      })),
  });
}

/** The sessions stopped, but the services step ended before it began. */
export function servicesNotStarted(base: Progress, reason: Reason): Progress {
  return frontendShutdownProgressSchema.parse({
    ...base,
    phase: 'incomplete',
    not_stopped: [...base.not_stopped, { what: 'daemon', reason }],
  });
}

/**
 * The helper's private result, reduced to what stopped and what did not. `lost` means its
 * reply was lost and this is what observation found afterwards, or null when that failed too.
 */
export function servicesProgress(
  base: Progress,
  result: HostShutdownServicesResult | null,
  lost: boolean,
): Progress {
  const stopped = [...base.stopped];
  const notStopped = [...base.not_stopped];
  const done = (progress: Omit<Progress, 'attempt_id'>) =>
    frontendShutdownProgressSchema.parse({ attempt_id: base.attempt_id, ...progress });
  if (!result)
    return done({
      phase: 'incomplete',
      stopped,
      not_stopped: [...notStopped, { what: 'daemon', reason: 'service_reply_lost' }],
    });
  if (result.refusal && result.journal === 'absent')
    return done({
      phase: 'incomplete',
      stopped,
      not_stopped: [...notStopped, { what: 'daemon', reason: helperRefusalReason(result.refusal) }],
    });
  const unconfirmed: Reason = lost ? 'service_reply_lost' : 'service_unconfirmed';
  if (result.actions.some((action) => action.name === 'stop-connector')) {
    if (result.connector === 'stopped') stopped.push({ what: 'connector' });
    // A connector that runs again was restored, or its stop was never sent.
    else if (result.connector !== 'running' && result.connector !== 'absent')
      notStopped.push({ what: 'connector', reason: unconfirmed });
  }
  const daemonSent = result.actions.some(
    (action) =>
      action.name === 'stop-daemon' && (action.state === 'started' || action.state === 'finished'),
  );
  if (result.daemon === 'stopped') stopped.push({ what: 'daemon' });
  else if (daemonSent || result.daemon === 'unknown' || result.daemon === 'unconfirmed')
    notStopped.push({ what: 'daemon', reason: unconfirmed });
  // A daemon stop never sent: the connector's own reason above says why, or it was withdrawn.
  else if (!notStopped.some((item) => item.what === 'connector'))
    notStopped.push({ what: 'daemon', reason: 'changed' });
  // Windows (fork 74): the daemon has stopped, but its supervisor is not proven gone. Only
  // `finished` proves it, and nothing is killed. The progress items have no supervisor, so
  // this is the one incomplete Windows stop that lists the daemon as stopped.
  const supervisor = result.actions.find((action) => action.name === 'stop-supervisor');
  const supervisorLeft = !!supervisor && supervisor.state !== 'finished';
  const phase = result.daemon === 'stopped' && !supervisorLeft ? 'stopped' : 'incomplete';
  // The daemon kept running, or may have: no start follows to restore this connector.
  const pending =
    phase === 'incomplete' &&
    stopped.some((item) => item.what === 'connector') &&
    result.actions.some(
      (action) => action.name === 'restore-connector' && action.state === 'planned',
    );
  return done({
    phase,
    stopped,
    not_stopped: notStopped,
    ...(pending ? { connector_restore: 'pending' as const } : {}),
  });
}
