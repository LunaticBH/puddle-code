import {
  HISTORY_CONTINUE_REFUSALS,
  historyContinueListSchema,
  type HistoryContinue,
  type HistoryContinueList,
  type HistoryContinueStartRequest,
} from '@puddle/shared';
import { ApiError } from '../../../lib/transport/api';
import type { HistoryEvent } from '../../../lib/transport/ws';
import { continuePreflightBase } from './queries';

/** What the store sends and hears. Every request, the event source and invalidation are injected. */
export interface ContinueDeps {
  /** `POST .../archive/:uuid/continue`, resolving with the 202 reply. Never sent twice. */
  start(uuid: string, body: HistoryContinueStartRequest): Promise<HistoryContinue>;
  /** `GET .../history/continues`, the raw reply: the store parses it. */
  list(): Promise<unknown>;
  /** `DELETE .../history/continues/:continue`. */
  cancel(id: string): Promise<void>;
  /** History events, returning the remover. */
  listen(listener: (event: HistoryEvent) => void): () => void;
  /** Connection changes, returning the remover. Never connects by itself. */
  onConnection(listener: (connected: boolean) => void): () => void;
  isConnected(): boolean;
  /** `invalidateEverywhere` for one query key. */
  invalidate(key: readonly unknown[]): void;
  /** Drops the cached preflights under a key prefix that no mounted dialog observes. */
  removeQueries(key: readonly unknown[]): void;
}

/**
 * The only definition of the store's state (brief D8). "This attachment" runs
 * from `attach()` to `detach()`. It holds no view: `continueView` chooses one.
 */
export interface ContinueSnapshot {
  /** The attached body's chat. */
  chat: string | null;
  /** A look of this attachment has answered. */
  looked: boolean;
  /** The profile's running continue, as last read in this attachment. */
  running: HistoryContinue | null;
  /** The profile's last ended continue, as last read in this attachment. */
  last: HistoryContinue | null;
  /** The continue this window follows: one it started, or one a look found running for `chat`. */
  held: string | null;
  heldUuid: string | null;
  heldName: string | null;
  heldState: HistoryContinue['state'] | null;
  /** A POST of this store is in flight, and the chat it names. */
  starting: boolean;
  startingUuid: string | null;
  /** A start of `chat` got no readable reply in this attachment. */
  unsure: boolean;
  /** A start of `chat` was refused in this attachment. */
  refusal: { code: string; details: Record<string, unknown> | null } | null;
  /** This window's cancel of `held`. */
  cancel: null | 'pending' | 'too_late';
  connected: boolean;
  /** The last look of this attachment failed. */
  lookFailed: boolean;
}

const EMPTY: ContinueSnapshot = Object.freeze({
  chat: null,
  looked: false,
  running: null,
  last: null,
  held: null,
  heldUuid: null,
  heldName: null,
  heldState: null,
  starting: false,
  startingUuid: null,
  unsure: false,
  refusal: null,
  cancel: null,
  connected: false,
  lookFailed: false,
});

/** A null on either side equals nothing. */
const same = (a: string | null | undefined, b: string | null | undefined) =>
  a !== null && a !== undefined && a === b;

function withHeld(
  s: ContinueSnapshot,
  id: string,
  uuid: string,
  name: string,
  state: HistoryContinue['state'],
): ContinueSnapshot {
  return {
    ...s,
    held: id,
    heldUuid: uuid,
    heldName: name,
    heldState: state,
    cancel: s.held === id ? s.cancel : null,
  };
}

function withoutHeld(s: ContinueSnapshot): ContinueSnapshot {
  return { ...s, held: null, heldUuid: null, heldName: null, heldState: null, cancel: null };
}

/**
 * One profile's continue as this window knows it (memory and history M17a),
 * kept outside React so closing the dialog never cancels anything: only
 * Cancel does. It listens only while a dialog body is attached. It never
 * polls and holds no timer: it reads the host's state on attach, on an event
 * whose state or step it does not hold, on a reconnect and on Check again.
 * A lost reply is looked at, never answered by sending again.
 */
export class ContinueStore {
  private snapshot: ContinueSnapshot = EMPTY;
  private readonly listeners = new Set<() => void>();
  private stopEvents: (() => void) | null = null;
  private stopConnection: (() => void) | null = null;
  /** Bumped by every look and by attach and detach, so an older reply is discarded. */
  private generation = 0;
  private inFlight = false;
  /** Ids heard of while a look was in flight, other than `running.id`. */
  private readonly noted = new Set<string>();
  /** Done continues whose projects were already read again (D10), across attachments. */
  private readonly invalidated = new Set<string>();

  constructor(
    readonly profileId: string,
    private readonly deps: ContinueDeps,
  ) {}

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  getSnapshot = (): ContinueSnapshot => this.snapshot;

  /** A dialog body for `uuid` mounted: listen, and look once. */
  attach(uuid: string): void {
    this.unlisten();
    this.reset();
    this.set({
      ...this.snapshot,
      chat: uuid,
      looked: false,
      running: null,
      last: null,
      unsure: false,
      refusal: null,
      lookFailed: false,
      connected: this.deps.isConnected(),
    });
    this.stopEvents = this.deps.listen(this.onEvent);
    this.stopConnection = this.deps.onConnection(this.onConnection);
    this.look();
  }

  /** The body unmounted. Nothing is cancelled, and a look in flight is discarded. */
  detach(): void {
    this.unlisten();
    this.reset();
    this.set({
      ...this.snapshot,
      chat: null,
      looked: false,
      running: null,
      last: null,
      unsure: false,
      refusal: null,
      lookFailed: false,
    });
  }

  /**
   * Sends one start for the attached chat. Resolves to the 202's id, else
   * null. `onSent` gets the same id before the settle notifies, so a view
   * that moves straight to this continue's outcome already knows it (E1).
   */
  start(name: string, accountId: number, onSent?: (id: string) => void): Promise<string | null> {
    const s = this.snapshot;
    if (s.starting || s.chat === null) return Promise.resolve(null);
    const uuid = s.chat;
    this.set({ ...s, starting: true, startingUuid: uuid, unsure: false, refusal: null });
    return this.deps.start(uuid, { name, account_id: accountId }).then(
      (reply) => {
        const current = this.snapshot;
        const known = current.running?.id === reply.id ? current.running : current.last;
        const read = known?.id === reply.id ? known : null;
        let next: ContinueSnapshot = { ...current, starting: false, startingUuid: null };
        next = withHeld(
          next,
          reply.id,
          reply.uuid,
          read?.name ?? reply.name,
          read?.state ?? 'running',
        );
        if (current.chat !== null && read === null) next = { ...next, running: reply };
        onSent?.(reply.id);
        this.set(next);
        return reply.id;
      },
      (error: unknown) => {
        const current = this.snapshot;
        const here = current.chat === uuid;
        const refused =
          error instanceof ApiError && Object.hasOwn(HISTORY_CONTINUE_REFUSALS, error.code);
        let next: ContinueSnapshot = { ...current, starting: false, startingUuid: null };
        if (here && refused) {
          next = { ...next, refusal: { code: error.code, details: error.details ?? null } };
        } else if (here) next = { ...next, unsure: true };
        this.set(next);
        if (here && (!refused || error.code === 'history_continue_running')) this.look();
        return null;
      },
    );
  }

  /** Asks the host once to stop the held continue. The event or the next look tells the end. */
  cancel(): void {
    const s = this.snapshot;
    if (s.held === null || s.cancel !== null) return;
    const id = s.held;
    this.set({ ...s, cancel: 'pending' });
    this.deps.cancel(id).then(
      () => undefined,
      (error: unknown) => {
        const current = this.snapshot;
        if (error instanceof ApiError && error.code === 'history_continue_committed') {
          if (current.held === id) this.set({ ...current, cancel: 'too_late' });
          return;
        }
        if (error instanceof ApiError && error.status === 404 && current.held === id) {
          this.set({ ...current, cancel: null });
        }
        if (current.chat !== null) this.look();
      },
    );
  }

  /** Continue again: drops the refusal, and the held continue when it is this chat's. No request. */
  forget(): void {
    const s = this.snapshot;
    const next = { ...s, refusal: null };
    this.set(same(s.heldUuid, s.chat) ? withoutHeld(next) : next);
  }

  /** Check again: one look. */
  checkAgain(): void {
    this.look();
  }

  private look(followUp = false): void {
    if (this.snapshot.chat === null) return;
    const generation = ++this.generation;
    this.inFlight = true;
    this.deps.list().then(
      (raw) => {
        if (generation !== this.generation) return;
        this.inFlight = false;
        const parsed = historyContinueListSchema.safeParse(raw);
        if (parsed.success) this.answer(parsed.data, followUp);
        else this.failed();
      },
      () => {
        if (generation !== this.generation) return;
        this.inFlight = false;
        this.failed();
      },
    );
  }

  private failed(): void {
    this.noted.clear();
    this.set({ ...this.snapshot, lookFailed: true });
  }

  private answer({ running, last }: HistoryContinueList, followUp: boolean): void {
    const s = this.snapshot;
    let next: ContinueSnapshot = { ...s, looked: true, running, last, lookFailed: false };
    if (running && same(running.uuid, s.chat)) {
      next = {
        ...withHeld(next, running.id, running.uuid, running.name, running.state),
        unsure: false,
      };
    } else if (same(s.held, running?.id) || same(s.held, last?.id)) {
      const read = same(s.held, running?.id) ? running! : last!;
      next = { ...next, heldName: read.name, heldState: read.state };
    } else if (s.held !== null && s.heldState !== 'running') {
      next = withoutHeld(next);
    }
    this.set(next);
    if (last?.state === 'done') this.done(last);
    const missing = [...this.noted].some((id) => id !== running?.id && id !== last?.id);
    this.noted.clear();
    if (missing && !followUp) this.look(true);
  }

  /** The first read of a done continue reads the project lists again (D10), once per id. */
  private done(operation: HistoryContinue): void {
    if (this.invalidated.has(operation.id)) return;
    this.invalidated.add(operation.id);
    this.deps.invalidate(['projects']);
    this.deps.invalidate(['project-catalogue']);
    this.deps.invalidate(['repos']);
    this.deps.removeQueries(continuePreflightBase(this.profileId, operation.uuid));
  }

  private onEvent = (event: HistoryEvent): void => {
    if (event.t !== 'history-continue' || event.profile_id !== this.profileId) return;
    const s = this.snapshot;
    if (s.chat === null) return;
    let next = s;
    if (same(s.held, event.id) && s.heldState !== event.state) {
      next = { ...next, heldState: event.state };
    }
    const running = s.running;
    if (
      running &&
      running.id === event.id &&
      running.state === event.state &&
      running.step === event.step
    ) {
      this.set({ ...next, running: { ...running, progress: event.progress } });
      return;
    }
    if (next !== s) this.set(next);
    if (this.inFlight && event.id !== running?.id) {
      this.noted.add(event.id);
      return;
    }
    this.look();
  };

  private onConnection = (connected: boolean): void => {
    if (this.snapshot.chat === null) return;
    this.set({ ...this.snapshot, connected });
    if (connected) this.look();
  };

  private unlisten(): void {
    this.stopEvents?.();
    this.stopEvents = null;
    this.stopConnection?.();
    this.stopConnection = null;
  }

  private reset(): void {
    this.generation += 1;
    this.inFlight = false;
    this.noted.clear();
  }

  private set(next: ContinueSnapshot): void {
    this.snapshot = next;
    for (const listener of this.listeners) listener();
  }
}

// The view (brief D9).

export type ContinueRow = 'Q1' | 'Q2' | 'Q3' | 'Q4' | 'Q5' | 'Q6' | 'Q7' | 'Q8';

interface ViewBase {
  row: ContinueRow;
  lookFailed: boolean;
}

export interface ContinueFormView extends ViewBase {
  kind: 'form';
  /** `this` while this chat's start is in flight, `other` for another chat's. */
  starting: 'this' | 'other' | null;
  /** The profile's running continue when it is another chat's. */
  other: HistoryContinue | null;
  refusal: ContinueSnapshot['refusal'];
  looked: boolean;
}

export type ContinueView =
  | ContinueFormView
  | (ViewBase & {
      kind: 'running';
      operation: HistoryContinue;
      cancel: ContinueSnapshot['cancel'];
      connected: boolean;
    })
  | (ViewBase & { kind: 'unsure' })
  | (ViewBase & { kind: 'restart'; name: string })
  | (ViewBase & { kind: 'replaced'; name: string })
  | (ViewBase & { kind: 'ended'; operation: HistoryContinue });

/**
 * The one place a view is chosen: rows Q1 to Q8, tried in order, the first
 * that holds wins. Reads only its arguments and never throws.
 */
export function continueView(s: ContinueSnapshot, dismissedId: string | null): ContinueView {
  const lookFailed = s.lookFailed;
  const form = (row: ContinueRow): ContinueFormView => ({
    kind: 'form',
    row,
    lookFailed,
    starting: s.starting ? (same(s.startingUuid, s.chat) ? 'this' : 'other') : null,
    other: s.running && !same(s.running.uuid, s.chat) ? s.running : null,
    refusal: s.refusal,
    looked: s.looked,
  });
  if (!s.looked) return form('Q1');
  if (s.running && same(s.running.uuid, s.chat)) {
    return {
      kind: 'running',
      row: 'Q2',
      lookFailed,
      operation: s.running,
      cancel: s.cancel,
      connected: s.connected,
    };
  }
  if (s.starting && same(s.startingUuid, s.chat)) return form('Q3');
  if (s.unsure) return { kind: 'unsure', row: 'Q4', lookFailed };
  const heldHere = same(s.heldUuid, s.chat) && s.heldState === 'running';
  if (heldHere && s.running === null && s.last === null) {
    return { kind: 'restart', row: 'Q5', lookFailed, name: s.heldName ?? '' };
  }
  if (heldHere && !same(s.held, s.running?.id) && !same(s.held, s.last?.id)) {
    return { kind: 'replaced', row: 'Q6', lookFailed, name: s.heldName ?? '' };
  }
  if (s.last && same(s.last.uuid, s.chat) && s.last.id !== dismissedId) {
    return { kind: 'ended', row: 'Q7', lookFailed, operation: s.last };
  }
  return form('Q8');
}

/**
 * E1: the session this mounted dialog opens by itself, only for the
 * continue its own start sent, ended done with a started chat.
 */
export function openOnDone(sentId: string | null, view: ContinueView): string | null {
  if (view.kind !== 'ended' || view.row !== 'Q7' || sentId === null) return null;
  const operation = view.operation;
  if (operation.id !== sentId || operation.state !== 'done') return null;
  if (operation.launch?.state !== 'started' || operation.session_id === null) return null;
  if (operation.project_id === null) return null;
  return `/project/${operation.project_id}/session/${operation.session_id}`;
}

/** E3: Continue again dismisses the last ended continue shown. */
export function dismissOnContinueAgain(
  s: ContinueSnapshot,
  dismissedId: string | null,
): string | null {
  return s.last ? s.last.id : dismissedId;
}
