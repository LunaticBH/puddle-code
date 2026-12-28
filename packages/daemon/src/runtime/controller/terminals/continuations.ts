import type { RuntimeEvent, WsClientMessage } from '@puddle/shared';
import type { RuntimeClient } from '../../transport/client.js';
import type { ReplayHistory } from '../../../ws/history.js';

export type ResumeRequest = NonNullable<Extract<WsClientMessage, { t: 'attach' }>['resume']>;
interface Entry {
  client: RuntimeClient;
  key: string;
  offset: number;
  through: number;
  data: string;
  history?: ReplayHistory;
  timer: NodeJS.Timeout;
}
interface Address {
  session_id: string;
  segment_id: string;
  generation: string;
  term: string;
}
const identity = (a: Address, cols: number, rows: number) =>
  JSON.stringify([a.session_id, a.segment_id, a.generation, a.term, cols, rows]);

/** No open viewer, socket, input route or lease is retained. Only observe the
 * existing controller event stream, and never span an owner disconnect. */
export class TerminalContinuations {
  private entries = new Map<string, Entry & { address: Address }>();
  private drop(id: string) {
    const entry = this.entries.get(id);
    if (!entry) return;
    this.entries.delete(id);
    clearTimeout(entry.timer);
    entry.history?.release();
  }

  keep(
    id: string,
    client: RuntimeClient,
    address: Address,
    cols: number,
    rows: number,
    offset: number,
    through: number,
    data: string,
    history?: ReplayHistory,
  ) {
    if (data.length > 65536) {
      history?.release();
      return;
    }
    while (this.entries.size >= 32) this.drop(this.entries.keys().next().value!);
    const timer = setTimeout(() => this.drop(id), 60000);
    timer.unref();
    this.entries.set(id, {
      client,
      address,
      key: identity(address, cols, rows),
      offset,
      through,
      data,
      history,
      timer,
    });
  }

  take(
    request: ResumeRequest,
    client: RuntimeClient,
    address: Address,
    cols: number,
    rows: number,
  ) {
    if (!request.id) return;
    const entry = this.entries.get(request.id);
    if (
      !entry ||
      entry.client !== client ||
      entry.key !== identity(address, cols, rows) ||
      entry.offset !== request.offset ||
      entry.history?.cursor !== request.before
    )
      return;
    this.entries.delete(request.id);
    clearTimeout(entry.timer);
    return entry;
  }

  invalidate(client: RuntimeClient, term?: string) {
    for (const [id, entry] of this.entries)
      if (client === entry.client && (!term || entry.address.term === term)) this.drop(id);
  }

  observe(client: RuntimeClient, event: RuntimeEvent) {
    if (event.t === 'native-lifecycle') return this.invalidate(client);
    if (event.t === 'terminal-created') return this.invalidate(client, event.terminal.term);
    if (event.t !== 'output' && event.t !== 'exit') return;
    for (const [id, entry] of this.entries) {
      if (
        entry.client !== client ||
        entry.address.term !== event.term ||
        event.cursor <= entry.through
      )
        continue;
      if (
        event.t === 'exit' ||
        entry.address.generation !== event.generation ||
        entry.address.segment_id !== event.segment_id ||
        entry.data.length + event.data.length > 65536
      ) {
        this.drop(id);
        continue;
      }
      entry.through = event.cursor;
      entry.data += event.data;
    }
  }
}
