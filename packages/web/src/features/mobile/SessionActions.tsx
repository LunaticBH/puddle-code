import { useState } from 'react';
import { Archive, ArchiveRestore, Play, Square } from 'lucide-react';
import type { Session } from '@puddle/shared';
import { api } from '../../lib/transport/api';
import { sessionDisplayName } from '../../lib/session-display';
import { Button } from '../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { SessionGlyph } from '../status/SessionGlyph';
import { sessionAlerts } from '../workspace/sessions/session-alerts';
import { sessionLifecycle } from '../workspace/sessions/lifecycle';
import { shownStatus } from '../workspace/sessions/shown-status';
import { phoneSessionDescription } from './session-labels';

export function SessionActions({
  session,
  connected,
  close,
  changed,
}: {
  session: Session;
  connected: boolean;
  close(): void;
  changed(): Promise<void>;
}) {
  const [title, setTitle] = useState(session.title ?? '');
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const action = async (fn: () => Promise<void>) => {
    setBusy(true);
    setMessage('');
    try {
      await fn();
      await changed();
      close();
    } catch (error) {
      setMessage(error instanceof Error ? error.message : 'Could not update this session.');
    } finally {
      setBusy(false);
    }
  };
  const { live, archived, resumable, resumeUnavailable } = sessionLifecycle(session);
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle className="flex items-center gap-2">
            <SessionGlyph
              status={shownStatus(session)}
              kind={session.kind}
              agentType={session.agent_type}
              detectedAgentType={session.detected_agent_type}
            />
            {sessionDisplayName(session)}
          </DialogTitle>
          <DialogDescription>{phoneSessionDescription(session)}</DialogDescription>
        </DialogHeader>
        <div className="space-y-1 overflow-hidden font-mono text-xs text-fg-muted">
          <p>{session.branch}</p>
          <p className="break-all">{session.worktree_path}</p>
        </div>
        {sessionAlerts(session).length > 0 && (
          <ul aria-label="Session alerts" className="grid gap-2 text-xs text-fg-muted">
            {sessionAlerts(session).map(({ icon: Icon, label, tone }) => (
              <li className="flex items-start gap-2" key={label}>
                <Icon className={`mt-0.5 size-4 shrink-0 ${tone}`} aria-hidden />
                {label}
              </li>
            ))}
          </ul>
        )}
        <form
          className="grid gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            void action(async () => {
              await api('PATCH', `/api/sessions/${session.id}`, { title });
            });
          }}
        >
          <Label htmlFor="session-title">Title</Label>
          <div className="flex gap-2">
            <Input
              id="session-title"
              value={title}
              placeholder="Use the agent’s title"
              maxLength={200}
              onChange={(event) => setTitle(event.target.value)}
            />
            <Button variant="secondary" disabled={!connected || busy} type="submit">
              Save
            </Button>
          </div>
        </form>
        <div className="grid gap-1">
          {!archived && (
            <Button
              variant="ghost"
              className="justify-start"
              disabled={!connected || busy || (!live && !resumable)}
              title={live ? undefined : resumeUnavailable}
              onClick={() =>
                void action(async () => {
                  await api('POST', `/api/sessions/${session.id}/${live ? 'kill' : 'resume'}`);
                })
              }
            >
              {live ? <Square /> : <Play />}
              {live ? 'Stop session' : 'Resume'}
            </Button>
          )}
          {!live && !archived && resumeUnavailable && (
            <p className="text-xs text-fg-muted">{resumeUnavailable}</p>
          )}
          <Button
            variant="ghost"
            className="justify-start"
            disabled={!connected || busy}
            onClick={() =>
              void action(async () => {
                await api(
                  'POST',
                  `/api/sessions/${session.id}/${archived ? 'unarchive' : 'archive'}`,
                );
              })
            }
          >
            {archived ? <ArchiveRestore /> : <Archive />}
            {archived ? 'Restore session' : 'Archive session'}
          </Button>
        </div>
        {message && (
          <p role="alert" className="text-sm text-danger">
            {message}
          </p>
        )}
      </DialogContent>
    </Dialog>
  );
}
