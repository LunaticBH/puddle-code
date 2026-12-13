import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { LazyTerminal } from '../terminal/LazyTerminal';
import type { LoginFlow } from './login-flow';

/**
 * In-app login: a terminal dialog attached to the account's login PTY. It opens on the click
 * (roadmap responsiveness L5): pending until the host has started the login, then the terminal,
 * or the request's failure in place of the terminal. It cannot be closed while pending. Once
 * the host reports the sign-in (K21) it says so and the flow closes it.
 */
export function LoginDialog({
  flow,
  onClose,
  onExit,
}: {
  flow: Exclude<LoginFlow, { phase: 'idle' }>;
  onClose: () => void;
  /** The login terminal exited. A clean exit closes the dialog; any other code stays readable. */
  onExit: (id: number, code: number) => void;
}) {
  const pending = flow.phase === 'pending';

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      {/* Near-fullscreen: the login IS the agent's first-run TUI (decision
          2026-08-06), so it gets a real terminal's canvas — the 28rem box it
          outgrew was sized for the old subcommand flows' few lines. The canvas is
          there from the first frame, in a fixed row below the header, so the terminal
          arriving moves nothing. */}
      <DialogContent
        className="h-[85vh] max-w-[calc(100vw-4rem)] grid-rows-[auto_minmax(0,1fr)]"
        showCloseButton={!pending}
        data-login-phase={flow.phase}
        data-login-outcome={flow.phase === 'ready' ? flow.outcome : undefined}
      >
        <DialogHeader>
          <DialogTitle>{flow.label} — login</DialogTitle>
          <DialogDescription
            role={
              flow.phase === 'failed' || (flow.phase === 'ready' && flow.outcome === 'refused')
                ? 'alert'
                : flow.phase === 'ready' && flow.outcome === 'signed_in'
                  ? 'status'
                  : undefined
            }
          >
            {describe(flow)}
          </DialogDescription>
        </DialogHeader>
        <div data-login-canvas className="min-h-0 overflow-hidden rounded-md bg-ground p-1">
          {flow.phase === 'ready' && (
            <LazyTerminal stream={flow.stream} onExit={(code) => onExit(flow.id, code)} />
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}

function describe(flow: Exclude<LoginFlow, { phase: 'idle' }>): string {
  switch (flow.phase) {
    case 'pending':
      return 'Starting the login on the host…';
    case 'failed':
      return `The login could not start: ${flow.message}`;
    case 'ready':
      if (flow.outcome === 'signed_in') return 'Signed in.';
      if (flow.outcome === 'refused')
        return 'The agent refused this sign-in. The output below may say why. Try again there, or close this.';
      if (flow.exitCode !== undefined)
        return `The login exited with code ${flow.exitCode} without completing. The output below may say why. Close this and try again.`;
      return `Complete the agent’s login flow below.${flow.hint !== undefined ? ` ${flow.hint}` : ' The account shows as logged in once it finishes cleanly.'}`;
  }
}
