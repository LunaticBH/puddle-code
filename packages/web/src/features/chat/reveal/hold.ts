import type { ChatRevealState } from '../state/chat-store';

type Reveal = Pick<ChatRevealState, 'id' | 'outcome'>;

const pendingOrShown = (outcome: Reveal['outcome']) => outcome === 'pending' || outcome === 'shown';

/**
 * The save hold (memory and history M10a). While a revealed place is shown and
 * the owner has not moved, no save may write it over the owner's saved place:
 * not the scroll timer's, not the unmount's, not a later reveal's. The owner's
 * first scroll, or Latest, releases it. Framework-free, so it has a unit
 * test.
 */
export class RevealHold {
  #active = false;
  /** An owner input (wheel, pointer, key, touch) since the hold started. */
  #input = false;
  /** The reveal whose mount started the hold, while the window is still the owner's. */
  #startedBy: number | null = null;

  get active(): boolean {
    return this.#active;
  }

  /** A reveal is pending: the old window is still shown, so its saves are the owner's. */
  pending(): void {}

  /** A reveal was shown: the window is about to show the revealed place. */
  shown(): void {
    this.#start(null);
  }

  /** A pane mounted on its own reveal: hold unless it already settled as a failure. */
  mount(reveal: Reveal): void {
    if (pendingOrShown(reveal.outcome)) this.#start(reveal.id);
  }

  maySave(): boolean {
    return !this.#active;
  }

  input(): void {
    if (this.#active) this.#input = true;
  }

  /** A scroll, and whether it was the pane's own. True when it released the hold. */
  scroll(own: boolean): boolean {
    if (!this.#active || own || !this.#input) return false;
    this.#release();
    return true;
  }

  /** The owner asked for the newest message. */
  latest(): void {
    this.#release();
  }

  /** A reveal settled: a failure releases only a hold its own mount started. */
  settled(reveal: Reveal): void {
    if (pendingOrShown(reveal.outcome)) return;
    if (this.#active && this.#startedBy === reveal.id) this.#release();
  }

  #start(startedBy: number | null): void {
    this.#active = true;
    this.#input = false;
    this.#startedBy = startedBy;
  }

  #release(): void {
    this.#active = false;
    this.#input = false;
    this.#startedBy = null;
  }
}

/**
 * Whether the reveal a pane finds at mount is its own: still pending, the one
 * its own transcript hook started, or one started after it took the store.
 * With no floor (a view that never takes a pending reveal) only the first two
 * hold.
 */
export function revealIsOwn(
  reveal: Reveal,
  ownReveal: number | null,
  revealFloor?: number,
): boolean {
  if (reveal.outcome === 'pending' || reveal.id === ownReveal) return true;
  return revealFloor !== undefined && reveal.id > revealFloor;
}
