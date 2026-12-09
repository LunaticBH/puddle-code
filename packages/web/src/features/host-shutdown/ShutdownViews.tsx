import type { HTMLAttributes, ReactNode } from 'react';
import { Check, LoaderCircle } from 'lucide-react';
import { Disclosure } from '../../components/ui/disclosure';
import { cn } from '../../lib/utils';
import { COPY, SUPERVISOR_LEFT, startFailedLine } from './copy';
import type { ShutdownInventory, ShutdownRow } from './inventory';
import type { ShutdownStep } from './progress';
import type { HostStoppedState } from './stopped-store';

function Rows({ rows }: { rows: ShutdownRow[] }) {
  return (
    <ul className="space-y-1">
      {rows.map((row) => (
        <li key={row.id} data-shutdown-session={row.id} className="flex min-w-0 gap-2 text-sm">
          <span className="truncate text-fg">{row.name}</span>
          {row.project && <span className="shrink-0 text-fg-muted">{row.project}</span>}
          {row.note && <span className="min-w-0 truncate text-fg-muted">· {row.note}</span>}
        </li>
      ))}
    </ul>
  );
}

function Section({
  title,
  children,
  ...props
}: { title: string; children: ReactNode } & HTMLAttributes<HTMLElement>) {
  return (
    <section className="space-y-1.5" {...props}>
      <h3 className="text-sm font-medium text-fg">{title}</h3>
      {children}
    </section>
  );
}

const Note = ({ children }: { children: ReactNode }) => (
  <p className="text-xs text-fg-secondary">{children}</p>
);

/** Working now (the one question) and Running, from the cache or the review. */
export function InventoryView({ inventory }: { inventory: ShutdownInventory }) {
  if (inventory.empty)
    return (
      <p className="text-sm text-fg" data-shutdown-nothing>
        {COPY.nothing}
      </p>
    );
  const working = inventory.workingAgents.length + inventory.workingTerminals.length > 0;
  const others = inventory.others.reduce((count, group) => count + group.rows.length, 0);
  return (
    <div className="space-y-4">
      {working && (
        <Section title="Working now" data-shutdown-working>
          {inventory.workingAgents.length > 0 && (
            <div className="space-y-1">
              <Rows rows={inventory.workingAgents} />
              <Note>{COPY.workingAgents}</Note>
            </div>
          )}
          {inventory.workingTerminals.length > 0 && (
            <div className="space-y-1">
              <Rows rows={inventory.workingTerminals} />
              <Note>{COPY.workingTerminals}</Note>
            </div>
          )}
        </Section>
      )}
      {(inventory.running.length > 0 || others > 0) && (
        <Section title="Running" data-shutdown-running>
          <Rows rows={inventory.running} />
          {others > 0 && (
            <Disclosure
              summary={`${others} in other profiles`}
              summaryClassName="text-sm"
              data-shutdown-others
            >
              <div className="mt-1.5 space-y-2 pl-4">
                {inventory.others.map((group) => (
                  <div key={group.profile} className="space-y-1">
                    <p className="text-xs text-fg-muted">{group.profile}</p>
                    <Rows rows={group.rows} />
                  </div>
                ))}
              </div>
            </Disclosure>
          )}
        </Section>
      )}
      {inventory.terminals && <Note>{COPY.terminals}</Note>}
    </div>
  );
}

/**
 * Also stops, filled in when the review arrives. Three lines are reserved meanwhile so the
 * dialog keeps its height when the review lands.
 */
export function AlsoStops({ pending, lines }: { pending: boolean; lines: string[] }) {
  return (
    <div className="min-h-[3lh] text-xs" data-shutdown-also>
      {pending ? (
        <p role="status" className="text-fg-muted">
          {COPY.checking}
        </p>
      ) : (
        lines.map((line) => (
          <p key={line} className="text-fg-secondary">
            {line}
          </p>
        ))
      )}
    </div>
  );
}

/**
 * Afterwards. The supervisor's line keeps its space, the placeholder's, until the review names
 * it. `note` is a line known before the review (the Windows one), so it never moves anything.
 */
export function Afterwards({
  supervision,
  placeholder,
  note = null,
}: {
  supervision: string | null;
  placeholder: string;
  note?: string | null;
}) {
  return (
    <Section title="Afterwards" data-shutdown-afterwards>
      <Note>{COPY.afterwards}</Note>
      <p
        aria-hidden={supervision === null}
        className={cn('text-xs text-fg-secondary', supervision === null && 'invisible')}
      >
        {supervision ?? placeholder}
      </p>
      {note && <Note>{note}</Note>}
    </Section>
  );
}

/** The Stopping list, ticked as each part completes. */
export function Steps({ steps }: { steps: ShutdownStep[] }) {
  return (
    <ol className="space-y-1.5" data-shutdown-steps>
      {steps.map((step) => (
        <li
          key={step.label}
          data-state={step.state}
          className={cn(
            'flex items-center gap-2 text-sm',
            step.state === 'waiting' ? 'text-fg-muted' : 'text-fg',
          )}
        >
          <span className="flex size-4 items-center justify-center" aria-hidden>
            {step.state === 'done' ? (
              <Check className="size-3.5 text-success" />
            ) : step.state === 'active' ? (
              <LoaderCircle className="size-3.5 animate-spin" />
            ) : null}
          </span>
          {step.label}
        </li>
      ))}
    </ol>
  );
}

/**
 * Under "Puddle is stopped" when no attempt is followed (another window, a reload or a closed
 * dialog): a Windows supervisor that did not exit, and why a Start failed, since the strip
 * with that line is hidden behind the dialog. Known from the window's state at once.
 */
export function StoppedNotes({
  state,
}: {
  state: Pick<HostStoppedState, 'startFailed' | 'supervisorLeft'>;
}) {
  return (
    <>
      {state.supervisorLeft && <Note>{SUPERVISOR_LEFT}</Note>}
      {state.startFailed && (
        <p role="alert" className="text-sm text-warning">
          {startFailedLine(state.supervisorLeft)}
        </p>
      )}
    </>
  );
}
