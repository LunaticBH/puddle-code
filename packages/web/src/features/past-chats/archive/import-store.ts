import type {
  HistoryContinue,
  HistoryContinueProgress,
  HistoryImport,
  HistoryImportReport,
  HistoryImportResponse,
  HistoryImportsResponse,
  HistoryIndexCoverage,
} from '@puddle/shared';
import { ApiError } from '../../../lib/transport/api';

/** The history events an import hears. It follows only `history-import`. */
export type ImportEvent =
  | { t: 'history-import'; profile_id: string; import: HistoryImport }
  | { t: 'history-changed'; profile_id: string }
  | { t: 'history-index'; profile_id: string; coverage: HistoryIndexCoverage }
  | {
      t: 'history-continue';
      profile_id: string;
      id: string;
      state: HistoryContinue['state'];
      step: HistoryContinue['step'];
      progress: HistoryContinueProgress | null;
    };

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
  /** The host refused the upload, or a look confirmed it never became an import. */
  | { kind: 'refused'; error: unknown }
  /** Cancelled during the upload, and a look confirmed nothing was imported. */
  | { kind: 'cancelled' }
  /**
   * The upload ended without a reply the store can trust: its reply was lost,
   * or Cancel aborted it. A look decides what happened. `failed` when the
   * look itself failed and Look again is offered.
   */
  | { kind: 'lost'; cause: 'lost' | 'cancel'; failed: boolean }
  /**
   * Nothing runs now, an import ended, and no look before the upload said
   * which import ended last, so the store cannot tell whether it was this one.
   */
  | { kind: 'unsure' };

/**
 * A failure of the upload request that says the host refused it. Anything
 * else (a lost connection, a reply cut by a proxy, a body that is not the
 * import) may have come after the host took the upload, so it is looked at.
 */
function refusal(error: unknown): boolean {
  return error instanceof ApiError && error.code !== 'unknown';
}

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
  /**
   * The import that ended last as this window knows it: an id, null for none,
   * undefined while no look has answered. Taken from looks answered before an
   * upload began and from imports this window saw end.
   */
  private lastSeen: string | null | undefined = undefined;
  /** `lastSeen` when the upload began: a lost upload follows only a newer end. */
  private before: string | null | undefined = undefined;
  /** The account the upload was for, to cancel only its own import after an abort. */
  private account: number | null = null;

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
    this.before = this.lastSeen;
    this.account = accountId;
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
            // The host may have taken the whole body before the abort. Say
            // nothing about the outcome until a look answers.
            this.set({ kind: 'lost', cause: 'cancel', failed: false });
            this.look();
          } else if (refusal(error)) {
            this.set({ kind: 'refused', error });
          } else {
            this.set({ kind: 'lost', cause: 'lost', failed: false });
            this.look();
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
    } else if (current.kind === 'lost' && current.failed) {
      this.set({ ...current, failed: false });
      this.look();
    }
  }

  private look(): void {
    const generation = this.generation;
    this.deps.list().then(
      (reply) => {
        if (generation !== this.generation) return;
        const current = this.snapshot;
        if (current.kind !== 'lost' && current.kind !== 'uploading') {
          this.lastSeen = reply.last?.id ?? null;
        }
        if (reply.running) {
          this.adopt(reply.running);
          return;
        }
        // The import this window followed ended while nothing listened.
        if (current.kind === 'running' && reply.last?.id === current.import.id) {
          this.follow(reply.last);
          return;
        }
        if (current.kind === 'lost') {
          // Nothing is running. Only an import that ended since the upload
          // began can be this upload's. An older one is not shown as if it were.
          const last = reply.last;
          if (last && this.before === undefined) this.set({ kind: 'unsure' });
          else if (last && last.id !== this.before) this.follow(last);
          else if (current.cause === 'cancel') this.set({ kind: 'cancelled' });
          else this.set({ kind: 'refused', error: null });
        }
      },
      () => {
        if (generation !== this.generation) return;
        const current = this.snapshot;
        if (current.kind === 'lost') this.set({ ...current, failed: true });
      },
    );
  }

  /**
   * An import found after an upload whose outcome was unknown. When the owner
   * pressed Cancel during that upload, the cancel goes to the import found:
   * once, and only to an import for the account this upload named.
   */
  private adopt(state: HistoryImport): void {
    const current = this.snapshot;
    const cancelling =
      current.kind === 'lost' &&
      current.cause === 'cancel' &&
      state.state === 'running' &&
      state.account_id === this.account;
    this.follow(state);
    if (cancelling) this.cancel();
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
    this.lastSeen = state.id;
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
    this.adopt(event.import);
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
