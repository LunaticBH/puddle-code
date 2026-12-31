import { browserScope, browserTransport } from '../../../lib/transport/browser-transport';
import { wsManager } from '../../../lib/transport/ws';
import { useSyncExternalStore } from 'react';
import {
  settleTuiDraft,
  TUI_DRAFT_CLOCK,
  type TuiDraft,
  type TuiDraftClock,
} from '../ripple/tui-draft';
import { isArrowInput, isModifiableInput, touchModifiedInput } from './touch-modifiers';

type PasteEncoder = (text: string) => string;
const encoders = new Map<string, PasteEncoder>();
const focusers = new Map<string, () => void>();
const cursorModes = new Map<string, () => boolean>();
const modifiers = new Map<string, number>();
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const changed = () => {
  for (const listener of listeners) listener();
};
const key = (session: string, term: string) => browserScope(JSON.stringify([session, term]));
const subscribeReady = (listener: () => void) => {
  const local = subscribe(listener);
  const socket = wsManager.onReadyChange(listener);
  return () => {
    local();
    socket();
  };
};
/** The refusal for input to a terminal that is not ready (C16a). */
export const TERMINAL_NOT_READY = 'The terminal is reconnecting. Nothing was sent.';
/** The refusal for input to a terminal with no registered xterm. */
export const TERMINAL_NOT_ATTACHED = 'Wait for the terminal to attach; nothing was sent';
/** The refusal for a multi-line message the terminal would not take as one paste. */
export const PASTE_NOT_BRACKETED =
  'The terminal is not taking pasted lines as one message. Nothing was sent. Use the terminal.';
const REFUSALS: ReadonlySet<string> = new Set([
  TERMINAL_NOT_READY,
  TERMINAL_NOT_ATTACHED,
  PASTE_NOT_BRACKETED,
]);
/**
 * Puddle's own refusal, thrown before anything left the browser. Any other
 * failure may have reached the host.
 */
export function isTerminalRefusal(error: unknown): error is Error {
  return error instanceof Error && REFUSALS.has(error.message);
}
const BRACKETED_PASTE_START = '\x1b[200~';
/**
 * Input would be delivered now: an xterm is registered for the terminal and
 * its attachment is ready (its canonical screen has arrived on an open socket).
 */
export function useTerminalInputReady(session: string, term: string): boolean {
  return useSyncExternalStore(
    subscribeReady,
    () => encoders.has(key(session, term)) && wsManager.inputReady(session, term),
  );
}

/** Reads a registered xterm's live screen for the draft guard (`ripple/tui-draft.ts`). */
export interface TerminalDraftReader {
  read(agentType: string | undefined): TuiDraft;
  /** When the screen last changed, on the draft clock's time line. */
  changedAt(): number;
}
const drafts = new Map<string, TerminalDraftReader>();
export function registerTerminalDraft(
  session: string,
  term: string,
  reader: TerminalDraftReader,
): () => void {
  const id = key(session, term);
  drafts.set(id, reader);
  return () => {
    if (drafts.get(id) === reader) drafts.delete(id);
  };
}
/**
 * What Claude's TUI shows in its composer, read only from a ready terminal
 * whose screen has settled. Fails closed: no reader, a terminal that is not
 * ready, a screen that keeps changing or a replaced reader all read `unknown`.
 */
export async function readTerminalDraft(
  session: string,
  term: string,
  agentType: string | undefined,
  clock: TuiDraftClock = TUI_DRAFT_CLOCK,
): Promise<TuiDraft> {
  const id = key(session, term);
  const reader = drafts.get(id);
  if (!reader) return { state: 'unknown' };
  return settleTuiDraft(
    {
      ready: () => drafts.get(id) === reader && wsManager.inputReady(session, term),
      read: () => reader.read(agentType),
      changedAt: () => reader.changedAt(),
    },
    clock,
  );
}
export function registerTerminalInput(
  session: string,
  term: string,
  encode: PasteEncoder,
  focus?: () => void,
  applicationCursorKeys?: () => boolean,
): () => void {
  const id = key(session, term);
  encoders.set(id, encode);
  if (focus) focusers.set(id, focus);
  if (applicationCursorKeys) cursorModes.set(id, applicationCursorKeys);
  else cursorModes.delete(id);
  changed();
  return () => {
    if (encoders.get(id) === encode) {
      encoders.delete(id);
      focusers.delete(id);
      cursorModes.delete(id);
      modifiers.delete(id);
      changed();
    }
  };
}
export function focusTerminal(session: string, term: string): void {
  focusers.get(key(session, term))?.();
}
export function useTerminalModifiers(session: string, term: string): number {
  return useSyncExternalStore(subscribe, () => modifiers.get(key(session, term)) ?? 0);
}
export function toggleTerminalModifier(session: string, term: string, bit: number): void {
  const id = key(session, term);
  modifiers.set(id, (modifiers.get(id) ?? 0) ^ bit);
  changed();
}
/** Spends the armed modifiers that apply to `data`, returning their bits (0 for none). */
function takeModifiers(id: string, data: string): number {
  const value = modifiers.get(id) ?? 0;
  // Device-query replies and mouse reports are not user keystrokes.
  if (!value || !isModifiableInput(data)) return 0;
  modifiers.delete(id);
  changed();
  return value;
}
export function consumeTerminalModifiers(session: string, term: string, data: string): string {
  const value = takeModifiers(key(session, term), data);
  return value ? touchModifiedInput(data, value) : data;
}
/**
 * Sends a strip key or composer text. A refusal leaves the armed one-shot
 * modifiers as they were, so "Nothing was sent" also means nothing changed.
 * They are spent before the write so a second tap during a remote round trip
 * cannot reuse them.
 */
export async function sendTerminalInput(
  session: string,
  term: string,
  text: string,
  paste = false,
): Promise<void> {
  return deliver(session, term, text, paste, false);
}

/**
 * Sends one chat message: a paste plus Enter, as `sendTerminalInput` with
 * `paste`. A message with a line break is refused unless the encoder wrapped
 * it in paste brackets (the TUI has bracketed paste on). Without them xterm
 * turns each line break into Enter, and the lines would arrive as separate
 * messages.
 */
export async function sendTerminalMessage(
  session: string,
  term: string,
  text: string,
): Promise<void> {
  return deliver(session, term, text, true, true);
}

async function deliver(
  session: string,
  term: string,
  text: string,
  paste: boolean,
  whole: boolean,
): Promise<void> {
  const id = key(session, term);
  const encode = encoders.get(id);
  if (!encode) throw new Error(TERMINAL_NOT_ATTACHED);
  if (!wsManager.inputReady(session, term)) throw new Error(TERMINAL_NOT_READY);
  const encoded = paste ? encode(text) : '';
  if (whole && /[\r\n]/.test(text) && !encoded.startsWith(BRACKETED_PASTE_START))
    throw new Error(PASTE_NOT_BRACKETED);
  const value = paste ? 0 : takeModifiers(id, text);
  let data = paste ? `${encoded}\r` : value ? touchModifiedInput(text, value) : text;
  if (!paste && isArrowInput(data) && cursorModes.get(id)?.()) data = `\x1bO${data.slice(-1)}`;
  try {
    await writeTerminalInput(session, term, data);
  } catch (error) {
    // Only Puddle's own refusal proves nothing left the browser: a failed remote
    // operation may still have been delivered, so its modifier stays spent.
    // Restore for the same attachment only, never over a modifier armed meanwhile.
    const refused = error instanceof Error && error.message === TERMINAL_NOT_READY;
    if (refused && value && encoders.get(id) === encode && !modifiers.has(id)) {
      modifiers.set(id, value);
      changed();
    }
    throw error;
  }
}

/** Explicit touch-menu paste: use xterm's encoder without the composer's trailing Enter. */
export async function pasteTerminalClipboard(
  session: string,
  term: string,
  active: () => boolean,
): Promise<void> {
  const id = key(session, term);
  const encode = encoders.get(id);
  const transport = browserTransport();
  const generation = transport?.generation;
  if (!encode || !active() || !wsManager.isConnected())
    throw new Error('Wait for the terminal to attach; nothing was pasted.');
  let text: string;
  try {
    // Start the read and focus inside the user's tap, before yielding to a browser permission prompt.
    const reading = navigator.clipboard.readText();
    focusTerminal(session, term);
    text = await reading;
  } catch {
    throw new Error(
      'Could not read the clipboard. Allow clipboard access or use your keyboard’s Paste action.',
    );
  }
  if (
    !active() ||
    encoders.get(id) !== encode ||
    browserTransport() !== transport ||
    transport?.generation !== generation ||
    !wsManager.isConnected()
  )
    throw new Error('The terminal changed; nothing was pasted. Try again in the active terminal.');
  if (text) await writeTerminalInput(session, term, encode(text));
}

/**
 * Delivers input or throws: a terminal that is not ready (reconnecting, or
 * re-attaching after a resume, restart or migration) refuses instead of
 * dropping the write, over the local socket and the remote transport alike.
 */
async function writeTerminalInput(session: string, term: string, data: string): Promise<void> {
  if (!wsManager.inputReady(session, term)) throw new Error(TERMINAL_NOT_READY);
  const remote = browserTransport();
  if (remote) await remote.input(session, term, data);
  else if (!wsManager.write(session, term, data)) throw new Error(TERMINAL_NOT_READY);
}
