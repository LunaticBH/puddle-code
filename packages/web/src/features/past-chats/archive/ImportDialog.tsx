import { useRef, useState, type DragEvent } from 'react';
import { X } from 'lucide-react';
import { Button } from '../../../components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '../../../components/ui/dialog';
import { Label } from '../../../components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '../../../components/ui/select';
import { useAccounts } from '../../../lib/queries/queries';
import { ImportProgress } from './ImportProgress';
import { ImportReport } from './ImportReport';
import { checkParts, formatBytes, refusalSentence } from './import-text';
import { useImport } from './use-import';

/**
 * Import a Claude app data export (application 28.77, memory and history
 * M7). The dialog opens at once: the account list loads inside it. One
 * multipart upload sends the chosen account first, then the parts in the
 * order shown, streamed from disk. Closing the dialog never cancels the
 * import: only Cancel does.
 */
export function ImportDialog({
  profileId,
  open,
  onOpenChange,
}: {
  profileId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent data-archive-import-dialog="" className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Import Claude app chats</DialogTitle>
          <DialogDescription>
            Choose the .zip parts of a Claude app data export and the account it came from. Chats
            already in the archive are updated, never duplicated.
          </DialogDescription>
        </DialogHeader>
        {open && <ImportBody profileId={profileId} onClose={() => onOpenChange(false)} />}
      </DialogContent>
    </Dialog>
  );
}

function ImportBody({ profileId, onClose }: { profileId: string; onClose: () => void }) {
  const accounts = useAccounts(profileId);
  const { store, snapshot } = useImport(profileId);
  const [accountId, setAccountId] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [dragging, setDragging] = useState(false);
  const input = useRef<HTMLInputElement | null>(null);

  const problem = files.length > 0 ? checkParts(files) : null;
  const ready = accountId !== '' && files.length > 0 && problem === null;

  const add = (chosen: FileList | null) => {
    if (!chosen) return;
    setFiles((current) => [...current, ...Array.from(chosen)]);
  };
  const onDrop = (event: DragEvent) => {
    event.preventDefault();
    setDragging(false);
    add(event.dataTransfer.files);
  };
  const again = () => {
    setFiles([]);
    store.reset();
  };

  if (snapshot.kind === 'uploading' || snapshot.kind === 'running') {
    return (
      <div className="flex flex-col gap-3">
        <ImportProgress store={store} snapshot={snapshot} />
        <p className="text-xs text-fg-muted">
          Closing this keeps the import running. The archive page shows its progress too.
        </p>
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={onClose}>
            Close
          </Button>
        </DialogFooter>
      </div>
    );
  }

  if (snapshot.kind === 'ended') {
    return (
      <div className="flex max-h-[60vh] flex-col gap-3 overflow-y-auto">
        <ImportReport ended={snapshot.import} report={snapshot.report} />
        {snapshot.reportFailed && (
          <p className="text-xs text-fg-muted">
            The report could not be read.{' '}
            <button type="button" className="text-fg underline" onClick={() => store.retry()}>
              Try again
            </button>
          </p>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={again}>
            Import another
          </Button>
          <Button type="button" onClick={onClose}>
            Done
          </Button>
        </DialogFooter>
      </div>
    );
  }

  if (snapshot.kind === 'refused' || snapshot.kind === 'cancelled' || snapshot.kind === 'lost') {
    const sentence =
      snapshot.kind === 'refused'
        ? refusalSentence(snapshot.error)
        : snapshot.kind === 'cancelled'
          ? 'The upload was cancelled. Nothing was imported.'
          : snapshot.failed
            ? 'The connection ended before the host answered, and Puddle could not look at what the host has.'
            : 'The connection ended before the host answered. Looking at what the host has.';
    return (
      <div className="flex flex-col gap-3">
        <p data-archive-import-refusal="" className="text-sm text-fg">
          {sentence}
        </p>
        <DialogFooter>
          {snapshot.kind === 'lost' && snapshot.failed && (
            <Button type="button" variant="ghost" onClick={() => store.retry()}>
              Look again
            </Button>
          )}
          {snapshot.kind !== 'lost' && (
            <Button type="button" onClick={again}>
              Choose files again
            </Button>
          )}
        </DialogFooter>
      </div>
    );
  }

  return (
    <form
      className="flex flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (ready) store.start(Number(accountId), files);
      }}
    >
      <div className="flex flex-col gap-1.5">
        <Label htmlFor="archive-import-account">Account the export came from</Label>
        <Select value={accountId} onValueChange={setAccountId} disabled={!accounts.data}>
          <SelectTrigger id="archive-import-account" data-archive-import-account="">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {accounts.data?.map((account) => (
              <SelectItem key={account.id} value={String(account.id)} detail={account.agent_type}>
                {account.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <p className="text-2xs text-fg-muted">
          {accounts.isError
            ? 'The accounts could not be read.'
            : !accounts.data
              ? 'Loading accounts'
              : accounts.data.length === 0
                ? 'This profile has no accounts yet. Add one in Settings first.'
                : ' '}
        </p>
      </div>
      <div
        data-archive-import-drop=""
        data-dragging={dragging ? '' : undefined}
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className="flex flex-col gap-1.5 rounded-[var(--ui-radius)] bg-elevated/50 p-3 transition-colors data-[dragging]:bg-elevated"
      >
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-fg-secondary">Export parts</span>
          <Button
            type="button"
            variant="secondary"
            size="sm"
            onClick={() => input.current?.click()}
          >
            Choose files
          </Button>
          <input
            ref={input}
            type="file"
            accept=".zip,application/zip"
            multiple
            hidden
            data-archive-import-files=""
            onChange={(event) => {
              add(event.target.files);
              event.target.value = '';
            }}
          />
        </div>
        <ul className="flex min-h-10 flex-col gap-0.5 text-xs">
          {files.length === 0 && <li className="text-fg-muted">Drop the .zip parts here.</li>}
          {files.map((file, index) => (
            <li key={`${index}:${file.name}`} className="group flex items-center gap-2">
              <span className="min-w-0 flex-1 truncate text-fg">{file.name}</span>
              <span className="tabular-nums text-fg-muted">{formatBytes(file.size)}</span>
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                className="text-fg-muted opacity-60 transition-opacity hover:text-fg group-hover:opacity-100"
                onClick={() => setFiles((current) => current.filter((_, at) => at !== index))}
              >
                <X className="size-3.5" />
              </button>
            </li>
          ))}
        </ul>
      </div>
      {problem && <p className="text-xs text-danger">{problem}</p>}
      <DialogFooter>
        <Button type="button" variant="ghost" onClick={onClose}>
          Close
        </Button>
        <Button type="submit" disabled={!ready}>
          Import
        </Button>
      </DialogFooter>
    </form>
  );
}
