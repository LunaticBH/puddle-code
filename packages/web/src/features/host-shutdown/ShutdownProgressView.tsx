import { useEffect } from 'react';
import { Button } from '../../components/ui/button';
import { DialogFooter } from '../../components/ui/dialog';
import { ApiError } from '../../lib/transport/api';
import { COPY, startFailedLine, supervisionPlaceholder, windowsNote } from './copy';
import { closeShutdown, endAttempt, followAttempt, type FollowedAttempt } from './dialog-store';
import type { InventoryNames } from './inventory';
import { finalPhase, shutdownOutcome, shutdownSteps, stoppedLine } from './progress';
import { useShutdownProgress } from './queries';
import { hostStopped, useHostStopped } from './stopped';
import { Afterwards, Steps } from './ShutdownViews';

/** Stopping, Stopped, Incomplete or a refusal, for the attempt the dialog follows. */
export function ShutdownProgressView({
  attempt,
  host,
  names,
}: {
  attempt: FollowedAttempt;
  host: string;
  names: InventoryNames;
}) {
  // Mounted only while the dialog is open: closing it ends the reads.
  const progress = useShutdownProgress(attempt.id, true);
  const stopped = useHostStopped();
  const phase = progress.data?.phase;
  const failed = progress.isError;
  // Only a Windows stop whose supervisor did not exit ends incomplete with the daemon stopped.
  const daemonStopped = !!progress.data?.stopped.some((item) => item.what === 'daemon');

  useEffect(() => {
    // The window's stopped state follows this attempt: the strip, the socket and the queries.
    if (phase === 'stopping_connector' || phase === 'stopping_daemon')
      hostStopped.notice({ stopping: true, attempt_id: attempt.id });
    else if (phase === 'stopped') hostStopped.stopped();
    // Its Start can be refused until the supervisor exits: the failure line says so.
    else if (phase === 'incomplete' && daemonStopped) hostStopped.stopped({ supervisorLeft: true });
    else if (phase === 'incomplete' || phase === 'refused')
      hostStopped.notice({ stopping: false, attempt_id: attempt.id });
    if (failed || (phase && finalPhase(phase))) endAttempt(attempt.id);
  }, [attempt.id, phase, failed, daemonStopped]);

  if (failed) {
    // 404: the frontend never accepted it. Anything else: the outcome is unknown.
    const unknown = !(progress.error instanceof ApiError && progress.error.status === 404);
    return (
      <>
        <p role="alert" className="text-sm text-warning" data-shutdown-progress="unknown">
          {unknown ? COPY.lost : 'Shut down did not start. Nothing was stopped.'}
        </p>
        <DialogFooter>
          <Button variant="ghost" onClick={closeShutdown}>
            Close
          </Button>
        </DialogFooter>
      </>
    );
  }

  const outcome = progress.data
    ? shutdownOutcome(progress.data, names.session, attempt.connector, attempt.windows)
    : ({ view: 'stopping' } as const);
  const kind = attempt.windows ? 'windows' : undefined;
  const start = (
    <Button
      disabled={stopped.starting}
      onClick={() =>
        void hostStopped.start().then((result) => {
          if (result === 'resumed') {
            followAttempt(null);
            closeShutdown();
          }
        })
      }
    >
      {stopped.starting ? 'Starting…' : 'Start Puddle'}
    </Button>
  );

  if (outcome.view === 'stopped')
    return (
      <>
        <div className="space-y-1" data-shutdown-progress="stopped">
          <p className="text-sm text-fg">Puddle is stopped on {host}.</p>
          <p className="text-xs text-fg-secondary">
            {stoppedLine(outcome.sessions, outcome.connector)}
          </p>
        </div>
        <Afterwards
          supervision={attempt.supervision}
          placeholder={supervisionPlaceholder(kind)}
          note={windowsNote(kind)}
        />
        {stopped.startFailed && (
          <p role="alert" className="text-sm text-warning">
            {startFailedLine(stopped.supervisorLeft)}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={closeShutdown}>
            Close
          </Button>
          {start}
        </DialogFooter>
      </>
    );

  if (outcome.view === 'incomplete')
    return (
      <>
        <div className="space-y-1.5" data-shutdown-progress="incomplete">
          <p className="text-sm text-fg">Shut down did not finish.</p>
          <ul className="space-y-1">
            {outcome.lines.map((line) => (
              <li key={line} className="text-xs text-fg-secondary">
                {line}
              </li>
            ))}
          </ul>
        </div>
        {daemonStopped && stopped.startFailed && (
          <p role="alert" className="text-sm text-warning">
            {startFailedLine(stopped.supervisorLeft)}
          </p>
        )}
        <DialogFooter>
          <Button variant="ghost" onClick={closeShutdown}>
            Close
          </Button>
          {/* With the daemon stopped there is nothing to review again: only Start brings it back. */}
          {daemonStopped ? (
            start
          ) : (
            <Button variant="ghost" onClick={() => followAttempt(null)}>
              Shut down again
            </Button>
          )}
        </DialogFooter>
      </>
    );

  if (outcome.view === 'refused')
    return (
      <>
        <p className="text-sm text-fg" data-shutdown-progress="refused">
          {outcome.line}
        </p>
        <DialogFooter>
          <Button variant="ghost" onClick={closeShutdown}>
            Close
          </Button>
        </DialogFooter>
      </>
    );

  return (
    <>
      <div data-shutdown-progress="stopping">
        <Steps steps={shutdownSteps(phase ?? 'checking', attempt.connector)} />
      </div>
      <DialogFooter>
        <Button variant="ghost" onClick={closeShutdown}>
          Close
        </Button>
      </DialogFooter>
    </>
  );
}
