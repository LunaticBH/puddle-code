import { useEffect, useRef, useState } from 'react';
import type { Session } from '@puddle/shared';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { Button } from '../../../components/ui/button';
import { Input } from '../../../components/ui/input';
import { Label } from '../../../components/ui/label';
import { ApiError, api } from '../../../lib/transport/api';
import { deleteUntitled } from '../../../lib/queries/untitled-queries';
import { rootParam } from '../../../lib/queries/worktree-queries';
import type { UntitledSaveRequest } from '../../editor/buffers/untitled-save-store';
import { settleUntitledWriters } from '../../editor/buffers/untitled-writers';

/**
 * The save-as step for an untitled draft (SPEC §8): pick a worktree-relative
 * path in the BOUND worktree, write the draft there, delete it from the
 * profile's untitled store, and let the Workspace swap the tab. Refuses to
 * overwrite — the target must not exist (the ordinary editor owns existing
 * files).
 */
export function UntitledSaveDialog({
  request,
  targetSession,
  targetRoot,
  targetLabel,
  profileId,
  onClose,
  onSaved,
}: {
  request: UntitledSaveRequest | null;
  /** The sidebar-bound worktree the draft saves into. */
  targetSession: Session | null;
  /**
   * `?root=` when the binding is a directory rather than a worktree (the
   * project's own repository, protocol 12.4) — a draft saves in there just the
   * same, and the tab that replaces it carries the root.
   */
  targetRoot?: string;
  /** What the description names as the destination: a branch, or a directory. */
  targetLabel: string;
  profileId: string | undefined;
  onClose: () => void;
  onSaved: (name: string, sessionId: string, path: string, root?: string) => void;
}) {
  const [path, setPath] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const currentRequest = useRef(request);
  currentRequest.current = request;
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  useEffect(() => {
    if (request) {
      setPath(request.name);
      setError(null);
    }
  }, [request]);

  const submit = async () => {
    if (!request || !targetSession || inFlight.current) return;
    const rel = path.trim().replace(/^\/+/, '').replace(/\/+$/, '');
    if (rel === '') {
      setError('Give the file a path.');
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      // Never overwrite silently: the target must not already exist.
      let exists = true;
      try {
        await api(
          'GET',
          `/api/worktrees/${targetSession.id}/file?path=${encodeURIComponent(rel)}${rootParam(targetRoot)}`,
        );
      } catch (e) {
        if (e instanceof ApiError && e.status === 404) exists = false;
        else if (e instanceof ApiError && e.status === 413) exists = true;
        else throw e;
      }
      if (!mounted.current || currentRequest.current !== request) return;
      if (exists) {
        setError(`${rel} already exists in ${targetLabel}.`);
        return;
      }
      if (profileId !== undefined) await settleUntitledWriters(profileId, request.name);
      if (!mounted.current || currentRequest.current !== request) return;
      await api(
        'PUT',
        `/api/worktrees/${targetSession.id}/file?path=${encodeURIComponent(rel)}${rootParam(targetRoot)}`,
        { content: request.content },
      );
      if (profileId !== undefined) {
        await deleteUntitled(profileId, request.name).catch(() => undefined);
      }
      onSaved(request.name, targetSession.id, rel, targetRoot);
    } catch (e) {
      if (mounted.current && currentRequest.current === request)
        setError(e instanceof Error ? e.message : 'Save failed');
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  };

  return (
    <Dialog
      open={request !== null}
      onOpenChange={(open) => !open && !inFlight.current && onClose()}
    >
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Save draft into the worktree</DialogTitle>
          <DialogDescription>
            {targetSession ? (
              <>
                Saves into <span className="text-fg-secondary">{targetLabel}</span> — what the
                sidebar is bound to.
              </>
            ) : (
              'No worktree is bound — open or focus a session first.'
            )}
          </DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-3"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          <div className="flex flex-col gap-1.5">
            <Label htmlFor="untitled-path">Worktree-relative path</Label>
            <Input
              id="untitled-path"
              placeholder="docs/notes.md"
              value={path}
              onChange={(e) => setPath(e.target.value)}
              autoFocus
            />
          </div>
          {error && <p className="text-xs text-danger">{error}</p>}
          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" disabled={busy || !targetSession}>
              Save
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
