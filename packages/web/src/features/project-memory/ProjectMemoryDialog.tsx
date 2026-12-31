import type { Account } from '@puddle/shared';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '../../components/ui/dialog';
import { MEMORY_LINES } from './memory-text';
import { MemoryView } from './MemoryView';

/**
 * A code project's memory view (memory and history M18b), opened from its header's menu. Radix
 * mounts the content only while open, so a closed dialogue runs no hook of the view. Closing
 * never asks: text that was not saved stays in this window's kept drafts.
 */
export function ProjectMemoryDialog({
  projectId,
  name,
  accounts,
  open,
  onOpenChange,
}: {
  projectId: string;
  name: string;
  accounts: readonly Pick<Account, 'id' | 'label'>[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        wide
        onOpenAutoFocus={(event) => {
          // The title and description are read first, then the view.
          event.preventDefault();
          (event.currentTarget as HTMLElement | null)?.focus();
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          // The sessions list names projects only for all projects. On one project the
          // top bar's project switcher holds the project's menu (0.6.2).
          (
            document.querySelector<HTMLElement>(
              `[data-sidebar-motion="sessions-project-${projectId}"]`,
            ) ?? document.querySelector<HTMLElement>('button.shell-project')
          )?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>{MEMORY_LINES.summary}</DialogTitle>
          <DialogDescription>
            <bdi>{name}</bdi>
          </DialogDescription>
        </DialogHeader>
        <MemoryView projectId={projectId} accounts={accounts} active />
      </DialogContent>
    </Dialog>
  );
}
