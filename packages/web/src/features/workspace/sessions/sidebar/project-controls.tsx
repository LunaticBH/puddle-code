import { PuddleGlyph } from '../../../../components/puddle-glyph';
import type { Account, Project } from '@puddle/shared';
import { Bot, Brain, Palette, Pencil, SquareTerminal } from 'lucide-react';
import { useState } from 'react';
import { Button } from '../../../../components/ui/button';
import { Input } from '../../../../components/ui/input';
import { ColourPicker } from '../../../../components/colour-picker';
import {
  ContextMenuContent,
  ContextMenuItem,
  ContextMenuSeparator,
} from '../../../../components/ui/context-menu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../../../components/ui/dialog';
import {
  appearanceColourClass,
  appearanceColourStyle,
} from '../../../../lib/appearance/appearance-colours';
import { useDaemonVersion, usePatchProject } from '../../../../lib/queries/queries';
import { toastError } from '../../../../lib/transport/errors';
import {
  projectColourSupported,
  customProjectColourSupported,
} from '../../../../lib/transport/protocol-support';
import type { ProjectHeaderActions } from './types';
import { ProjectWindowMenu } from '../../../windows/menus/project-window-menu';
import { useProjectMemoryOffered } from '../../../project-memory/availability';
import { MEMORY_LINES } from '../../../project-memory/memory-text';
import { ProjectMemoryDialog } from '../../../project-memory/ProjectMemoryDialog';

/**
 * A project-name drag reorders projects; its payload is this private MIME so no
 * pane or list mistakes it for a tab drag (reordering rides dragover, the
 * payload itself is never dropped anywhere).
 */
export const PROJECT_MIME = 'application/x-puddle-project';

/**
 * The project header's right-click menu: start a new agent or terminal IN that
 * project — the same create dialogue the sidebar's fixed controls open, seeded
 * with this project instead of the current one — and edit the label the header
 * is showing. `editLabel` names THAT label (the name in the expanded header, the
 * abbreviation on the collapsed rail) and opens the very editor a double-click
 * on it opens, so each menu offers exactly the field under the cursor. A code
 * project's menu also offers "Memory" where the host serves project memory, which
 * opens the memory view in a dialogue (memory and history M18b, a chat project's
 * home holds it instead).
 */
export function ProjectMenuBody({
  projectId,
  name,
  colour,
  kind,
  accounts,
  actions,
  editLabel,
}: {
  projectId: string;
  name: string;
  colour: Project['colour'];
  /** The project's kind, absent from an older host: a code project. */
  kind?: Project['kind'];
  accounts: readonly Pick<Account, 'id' | 'label'>[];
  actions: Omit<ProjectHeaderActions, 'onMoveProject'>;
  editLabel?: { label: string; onSelect: () => void };
}) {
  const [choosingColour, setChoosingColour] = useState(false);
  const [rename, setRename] = useState<string | null>(null);
  const memoryOffered = useProjectMemoryOffered();
  const [memoryOpen, setMemoryOpen] = useState(false);
  const showMemory = memoryOffered && kind !== 'chat' && projectId !== '';
  const patch = usePatchProject();
  const protocol = useDaemonVersion().data?.protocol;
  const colourSupported = projectColourSupported(protocol);
  const setColour = (next: string | null) =>
    patch.mutate(
      { id: projectId, colour: next },
      { onSuccess: () => setChoosingColour(false), onError: toastError },
    );
  return (
    <>
      <ContextMenuContent>
        <ProjectWindowMenu projectId={projectId} />
        <ContextMenuItem onSelect={() => actions.onNewSessionIn(projectId)}>
          <Bot />
          New agent
        </ContextMenuItem>
        <ContextMenuItem onSelect={() => actions.onNewTerminalIn(projectId)}>
          <SquareTerminal />
          New terminal
        </ContextMenuItem>
        {actions.onNewHuddleIn && (
          <ContextMenuItem onSelect={() => actions.onNewHuddleIn?.(projectId)}>
            <PuddleGlyph className="size-4" />
            New huddle
          </ContextMenuItem>
        )}
        <ContextMenuSeparator />
        <ContextMenuItem onSelect={editLabel?.onSelect ?? (() => setRename(name))}>
          <Pencil />
          {editLabel?.label ?? 'Change project name'}
        </ContextMenuItem>
        {colourSupported && (
          <ContextMenuItem onSelect={() => setChoosingColour(true)}>
            <Palette />
            Change project colour
          </ContextMenuItem>
        )}
        {showMemory && (
          <ContextMenuItem onSelect={() => setMemoryOpen(true)}>
            <Brain />
            {MEMORY_LINES.summary}
          </ContextMenuItem>
        )}
      </ContextMenuContent>
      <Dialog
        open={rename !== null}
        onOpenChange={(open) => {
          if (!open) setRename(null);
        }}
      >
        <DialogContent aria-describedby={undefined}>
          <DialogHeader>
            <DialogTitle>Change project name</DialogTitle>
          </DialogHeader>
          <form
            className="flex flex-col gap-3"
            onSubmit={(event) => {
              event.preventDefault();
              const next = rename?.trim();
              if (!next) return;
              if (next === name) setRename(null);
              else
                patch.mutate(
                  { id: projectId, name: next },
                  { onSuccess: () => setRename(null), onError: toastError },
                );
            }}
          >
            <Input
              aria-label="Project name"
              value={rename ?? ''}
              maxLength={100}
              onFocus={(event) => event.target.select()}
              onChange={(event) => setRename(event.target.value)}
            />
            <Button
              type="submit"
              className="self-end"
              disabled={!rename?.trim() || patch.isPending}
            >
              Save
            </Button>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={choosingColour} onOpenChange={setChoosingColour}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Project colour</DialogTitle>
            <DialogDescription
              className={appearanceColourClass(colour)}
              style={appearanceColourStyle(colour)}
            >
              {name}
            </DialogDescription>
          </DialogHeader>
          <ColourPicker
            value={colour}
            label="Project colour"
            disabled={patch.isPending}
            onChange={setColour}
            onCustomChange={customProjectColourSupported(protocol) ? setColour : undefined}
          />
        </DialogContent>
      </Dialog>
      {showMemory && (
        <ProjectMemoryDialog
          projectId={projectId}
          name={name}
          accounts={accounts}
          open={memoryOpen}
          onOpenChange={setMemoryOpen}
        />
      )}
    </>
  );
}
