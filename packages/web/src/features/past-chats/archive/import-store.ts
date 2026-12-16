import type {
  HistoryImport,
  HistoryImportReport,
  HistoryImportResponse,
  HistoryImportsResponse,
} from '@puddle/shared';
import { UploadLostError } from '../../../lib/transport/upload';

/** The history events an import follows. */
export type ImportEvent =
  | { t: 'history-import'; profile_id: string; import: HistoryImport }
  | { t: 'history-changed'; profile_id: string };

export interface ImportDeps {
  /** The one multipart POST. Resolves with the 202 reply. */
  send(
    form: FormData,
    signal: AbortSignal,
    progress: (sent: number, total: number) => void,
  ): Promise<HistoryImport>;
  get(id: string): Promise<HistoryImportResponse>;
  list(): Promise<HistoryImportsResponse>;
  cancel(id: string): Promise<void>;
  /** Listens to history events, returning the remover. */
  listen(listener: (event: ImportEvent) => void): () => void;
}

export type ImportSnapshot =
  | { kind: 'idle' }
  | { kind: 'uploading'; sent: number; total: number }
  | { kind: 'running'; import: HistoryImport; cancelling: boolean }
  | {
      kind: 'ended';
      import: HistoryImport;
      report: HistoryImportReport | null;
      /** The report could not be read: Retry asks once more. */
      reportFailed: boolean;
    }
  | { kind: 'refused'; error: unknown }
  | { kind: 'cancelled' }
  | { kind: 'lost'; failed: boolean };

/**
 * The form the upload sends: `account_id` first, which the host checks before
 * it stages a byte, then each part in the order shown. The parts go in as the
 * `File` objects they are, so the browser streams them from disk.
 */
export function importForm(accountId: number, files: readonly File[]): FormData {
  const form = new FormData();
  form.append('account_id', String(accountId));
  for (const file of files) form.append('parts', file);
  return form;
}

/**
 * One profile's import, kept outside React so closing the dialog, leaving the
 * page or switching views never cancels it: only Cancel does. It listens to
 * history events only while an archive view is mounted or its own upload is
 * in flight, and it never sends an upload twice. A lost reply is looked at
 * with a read, never answered by sending again.
 */
export class ImportStore {
  private snapshot: ImportSnapshot = { kind: 'idle' };
  private readonly listeners = new Set<() => void>();
  private mounts = 0;
  private stopListening: (() => void) | null = null;
  private upload: AbortController | null = null;
  /** Bumped by every change of course, so a late reply to an older look is ignored. */
  private generation = 0;
  private reportFor: string | null = null;

  constructor(
    readonly profileId: string,
    private readonly deps: ImportDeps,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ImportSnapshot => this.snapshot;

  /** An archive view mounted: look once for a running import, and listen. */
  attach(): void {
    this.mounts += 1;
    this.listen();
    if (this.snapshot.kind !== 'uploading') this.look();
  }

  /** An archive view unmounted. Nothing is cancelled. */
  detach(): void {
    this.mounts = Math.max(0, this.mounts - 1);
    this.listen();
  }

  start(accountId: number, files: readonly File[]): void {
    if (this.snapshot.kind === 'uploading' || this.snapshot.kind === 'running') return;
    const total = files.reduce((sum, file) => sum + file.size, 0);
    const controller = new AbortController();
    this.upload = controller;
    const generation = ++this.generation;
    this.set({ kind: 'uploading', sent: 0, total });
    this.deps
      .send(importForm(accountId, files), controller.signal, (sent, size) => {
        if (generation === this.generation && this.snapshot.kind === 'uploading') {
          this.set({ kind: 'uploading', sent, total: size || total });
        }
      })
      .then(
        (accepted) => {
          if (generation !== this.generation) return;
          this.upload = null;
          this.follow(accepted);
        },
        (error: unknown) => {
          if (generation !== this.generation) return;
          this.upload = null;
          if (controller.signal.aborted) {
            // The host may have taken the whole body before the abort: look.
            this.set({ kind: 'cancelled' });
            this.look();
          } else if (error instanceof UploadLostError) {
            this.set({ kind: 'lost', failed: false });
            this.look();
          } else {
            this.set({ kind: 'refused', error });
          }
        },
      )
      .finally(() => this.listen());
  }

  /** Cancel: abort the upload, or ask the host once to stop the import. */
  cancel(): void {
    const current = this.snapshot;
    if (current.kind === 'uploading') {
      this.upload?.abort();
      return;
    }
    if (current.kind !== 'running' || current.cancelling) return;
    this.set({ ...current, cancelling: true });
    // The events say when it stopped. A lost reply is seen there, never resent.
    this.deps.cancel(current.import.id).catch(() => undefined);
  }

  /** Back to the form, after an import ended or the upload was refused. */
  reset(): void {
    if (this.snapshot.kind === 'uploading' || this.snapshot.kind === 'running') return;
    this.generation += 1;
    this.set({ kind: 'idle' });
  }

  /** Ask again for a report that could not be read, or look again after a failed look. */
  retry(): void {
    const current = this.snapshot;
    if (current.kind === 'ended' && current.report === null) {
      this.reportFor = null;
      this.fetchReport(current.import);
    } else if (current.kind === 'lost') {
      this.look();
    }
  }

  private look(): void {
    const generation = this.generation;
    this.deps.list().then(
      (reply) => {
        if (generation !== this.generation) return;
        const current = this.snapshot;
        if (reply.running) {
          this.follow(reply.running);
          return;
        }
        // The import this window followed ended while nothing listened.
        if (current.kind === 'running' && reply.last?.id === current.import.id) {
          this.follow(reply.last);
          return;
        }
        if (current.kind === 'lost') {
          // Nothing is running: the upload never became an import, or it
          // already ended. The last one is shown only if it is the newest.
          if (reply.last) this.follow(reply.last);
          else this.set({ kind: 'refused', error: null });
        }
      },
      () => {
        if (generation !== this.generation) return;
        if (this.snapshot.kind === 'lost') this.set({ kind: 'lost', failed: true });
      },
    );
  }

  private follow(state: HistoryImport): void {
    if (state.state === 'running') {
      const cancelling =
        this.snapshot.kind === 'running' && this.snapshot.import.id === state.id
          ? this.snapshot.cancelling
          : false;
      this.set({ kind: 'running', import: state, cancelling });
      this.listen();
      return;
    }
    this.set({ kind: 'ended', import: state, report: null, reportFailed: false });
    this.fetchReport(state);
  }

  private fetchReport(state: HistoryImport): void {
    if (this.reportFor === state.id) return;
    this.reportFor = state.id;
    const generation = this.generation;
    this.deps.get(state.id).then(
      (reply) => {
        if (generation !== this.generation) return;
        this.set({
          kind: 'ended',
          import: reply.import,
          report: reply.report,
          reportFailed: reply.report === null,
        });
      },
      () => {
        if (generation !== this.generation) return;
        this.reportFor = null;
        this.set({ kind: 'ended', import: state, report: null, reportFailed: true });
      },
    );
  }

  private onEvent = (event: ImportEvent): void => {
    if (event.t !== 'history-import' || event.profile_id !== this.profileId) return;
    const current = this.snapshot;
    // While this window uploads, the 202 reply starts following: an event
    // that arrives first is the same import and is read from that reply.
    if (current.kind === 'uploading') return;
    if (current.kind === 'ended' && current.import.id === event.import.id) return;
    this.follow(event.import);
  };

  /** Listen exactly while a view is mounted or an upload is in flight. */
  private listen(): void {
    const wanted = this.mounts > 0 || this.upload !== null;
    if (wanted && !this.stopListening) this.stopListening = this.deps.listen(this.onEvent);
    if (!wanted && this.stopListening) {
      this.stopListening();
      this.stopListening = null;
    }
  }

  private set(next: ImportSnapshot): void {
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }
}
