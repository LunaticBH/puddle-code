import { useEffect, useRef, useState } from 'react';
import { Button } from '../../components/ui/button';
import { HOME_STREAM } from '@puddle/shared';
import { SquareTerminal } from 'lucide-react';
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from '../../components/ui/dialog';
import { wsManager } from '../../lib/transport/ws';
import { LazyTerminal } from '../terminal/LazyTerminal';

export function HomeTerminal() {
  const [open, setOpen] = useState(false);
  const [term, setTerm] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const dialog = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    let visible = true;
    void wsManager.spawnShell(HOME_STREAM).then(
      (id) => {
        if (visible) setTerm(id);
      },
      (cause: unknown) => {
        if (visible) setError(cause instanceof Error ? cause.message : 'Could not open terminal.');
      },
    );
    return () => {
      visible = false;
    };
  }, [open]);

  function changeOpen(next: boolean) {
    setTerm(null);
    setError(null);
    setOpen(next);
  }

  return (
    <Dialog open={open} onOpenChange={changeOpen}>
      <DialogTrigger asChild>
        <Button variant="ghost" size="sm">
          <SquareTerminal /> Open terminal
        </Button>
      </DialogTrigger>
      <DialogContent
        ref={dialog}
        tabIndex={-1}
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          dialog.current?.focus();
        }}
        className="flex h-[min(34rem,calc(var(--phone-height,100dvh)-2rem))] max-w-4xl flex-col gap-0 overflow-hidden p-1"
      >
        <header className="flex min-h-10 shrink-0 items-center gap-2 px-3 pr-11">
          <SquareTerminal aria-hidden className="size-4 text-fg-muted" />
          <DialogTitle className="text-sm font-medium">Terminal</DialogTitle>
          {term && (
            <button
              type="button"
              className="ml-auto cursor-pointer rounded-md px-2 py-1 text-xs text-fg-secondary hover:bg-elevated hover:text-fg"
              onClick={() => wsManager.killShell(HOME_STREAM, term)}
            >
              End shell
            </button>
          )}
        </header>
        <div className="min-h-0 flex-1 overflow-hidden rounded-[var(--ui-radius)] bg-ground p-1">
          {term ? (
            <LazyTerminal
              stream={HOME_STREAM}
              term={term}
              autoFocus
              onExit={() => changeOpen(false)}
            />
          ) : (
            <p role="status" className="p-2 text-sm text-fg-muted">
              {error ?? 'Opening terminal…'}
            </p>
          )}
        </div>
      </DialogContent>
    </Dialog>
  );
}
