import { useImperativeHandle, useState, type Ref } from 'react';
import type { AgentTerminalKind, Session } from '@puddle/shared';
import { NewSessionDialog } from './NewSessionDialog';

/** Where the create dialogue lands its session, when not the workspace's current project. */
export interface CreateTarget {
  projectId: string;
  repoId: number;
}

export interface CreateSessionOpener {
  /**
   * Opens the dialogue. `target` retargets it to another project (a project header's
   * context menu), and `'keep'` leaves the last target in place, as the shell's handler
   * always has. `seedAccountId` preselects an account.
   */
  open(kind: AgentTerminalKind, target?: CreateTarget | 'keep', seedAccountId?: number): void;
}

/**
 * Owns the new-session dialogue's open state, so opening it renders only the dialogue and
 * never the workspace around it (roadmap responsiveness L5). The workspace reaches it
 * through `opener`, whose `open` keeps one identity for the host's lifetime.
 */
export function CreateSessionHost({
  opener,
  projectId,
  repoId,
  onCreated,
}: {
  opener: Ref<CreateSessionOpener>;
  /** The workspace's current project and its repository, the default target. */
  projectId: string;
  repoId: number;
  onCreated: (session: Session) => void;
}) {
  const [creating, setCreating] = useState(false);
  const [kind, setKind] = useState<AgentTerminalKind>('agent');
  const [seedAccountId, setSeedAccountId] = useState<number | undefined>(undefined);
  const [target, setTarget] = useState<CreateTarget | null>(null);
  useImperativeHandle(
    opener,
    () => ({
      open(nextKind, nextTarget, nextSeed) {
        setSeedAccountId(nextSeed);
        if (nextTarget !== 'keep') setTarget(nextTarget ?? null);
        setKind(nextKind);
        setCreating(true);
      },
    }),
    [],
  );
  return (
    <NewSessionDialog
      projectId={target?.projectId ?? projectId}
      repoId={target?.repoId ?? repoId}
      open={creating}
      kind={kind}
      seedAccountId={seedAccountId}
      onOpenChange={setCreating}
      // Navigate to the session's OWN project: a header context menu can create it in a
      // project other than the one the URL names.
      onCreated={onCreated}
    />
  );
}
