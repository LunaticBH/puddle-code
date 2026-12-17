/**
 * What a history index slice reads and what it may use (memory and history
 * M8a): the limits of D5, the dependencies tests inject, and the shape of a
 * slice read before anything is written. Shared by `catch-up.ts` and the
 * chat and archive readers beside it.
 */
import type { z } from 'zod';
import type { ChatTranscriptHooks } from '../../agents/adapter.js';
import type { LineFiles } from '../../sessions/transcript/lines.js';
import type { TextReaderOptions } from '../archive/text-reader.js';
import type { ArchiveFs } from '../files.js';
import type { StorageProbe } from '../import/storage.js';
import type { indexCatchUpOutputSchema } from '../worker/tasks/index-contracts.js';
import type { SourceFs } from './sources.js';
import type { IndexText } from './text.js';

/** A slice: at most this many lines or messages (D5). */
export const INDEX_SLICE_LINES = 4_096;
/** A slice: at most this many bytes read, or of archive text (D5). */
export const INDEX_SLICE_BYTES = 8 * 1024 * 1024;
/** Rows deleted in one call when a source is reset or gone. */
export const INDEX_DELETE_BATCH = 4_096;
/** Messages asked of the archive reader at once: its page cap. */
export const ARCHIVE_PAGE_MESSAGES = 100;
/**
 * Deferrals in a row after which a source is set aside: it leaves `waiting`
 * and is counted as `parked` until the next source page that names it.
 */
export const INDEX_DEFER_TRIES = 8;

export type CatchUpOutput = z.infer<typeof indexCatchUpOutputSchema>;

export interface CatchUpInput {
  profilesDir: string;
  profile: string;
  source: number | null;
  /** The catalogue id of a chat source to check, when `source` is null. */
  chat?: number;
}

export interface CatchUpContext {
  readonly cancelled: boolean;
  throwIfCancelled(): void;
}

export interface CatchUpDeps {
  fs: ArchiveFs;
  /** The calls the chat source guard makes (`sources.ts`). */
  sourceFs: SourceFs;
  /** How the archive reader opens a chat file. Tests inject faults. */
  text?: TextReaderOptions;
  /** How transcripts are opened. Tests count the bytes read. */
  files?: LineFiles;
  probe: StorageProbe;
  platform: NodeJS.Platform;
  hooks(agent: string): Promise<ChatTranscriptHooks | null>;
  /** Called before each line or message is taken. Tests hold a slice here. */
  onItem?(at: number): Promise<void>;
}

export interface SourceRow {
  id: number;
  kind: 'chat' | 'archive';
  key: string;
  agent: string | null;
  ref: string | null;
  account: number | null;
  digest: string | null;
  indexed_digest: string | null;
  position: number;
  inside: number | null;
  prefix_hash: string | null;
  state: 'live' | 'reset' | 'gone';
}

export interface Row extends IndexText {
  offset: number | null;
  length: number | null;
  number: number | null;
}

/** What reading a source found, before anything is written. */
export type Read =
  | { kind: 'rows'; rows: Row[]; update: Record<string, number | string | null>; more: boolean }
  | { kind: 'reset' }
  | { kind: 'missing' }
  | { kind: 'refused' }
  | { kind: 'deferred' };
