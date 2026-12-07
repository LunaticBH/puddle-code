/**
 * Which of the chat's disclosures the owner opened, kept above the lines
 * themselves (chat-mode C13 review). A live activity group changes shape when
 * a second call joins a lone one: the lone call's line moves inside the
 * group's, so React mounts it again. Its open state and focus live here so
 * the new line comes back as the owner left it. Pure, so it is tested without
 * a DOM. One store per message list, holding only lines the owner toggled.
 */

/** At most this many toggled lines are remembered, the oldest forgotten first. */
export const OPEN_STATE_LIMIT = 500;

export class ChatOpenState {
  private readonly open = new Map<string, boolean>();
  private readonly focused = new Set<string>();

  /**
   * Whether the line `key` starts open: as the owner left it, or, for a group
   * never toggled, open when one of its `members` is open, so an opened call
   * stays in view when a second call joins it.
   */
  isOpen(key: string, members: readonly string[] = []): boolean {
    const own = this.open.get(key);
    if (own !== undefined) return own;
    return members.some((member) => this.open.get(member) === true);
  }

  /** Records the owner opening or closing the line `key`. */
  set(key: string, open: boolean): void {
    this.open.delete(key);
    this.open.set(key, open);
    if (this.open.size > OPEN_STATE_LIMIT) {
      const oldest = this.open.keys().next().value;
      if (oldest !== undefined) this.open.delete(oldest);
    }
  }

  /**
   * Notes that the line `key` held focus as it unmounted. A line mounted again
   * in the same commit takes it with `takeFocus`. Anything not taken by the
   * end of the current task is dropped, so focus never jumps to a line shown
   * later, such as after switching to the terminal and back.
   */
  leaveFocused(key: string): void {
    this.focused.add(key);
    queueMicrotask(() => this.focused.delete(key));
  }

  /** Whether the line `key` should take the focus its earlier mount held. */
  takeFocus(key: string): boolean {
    return this.focused.delete(key);
  }
}

/** The key of one tool call's line. */
export const toolOpenKey = (toolId: string) => `tool:${toolId}`;

/** The key of a subagent's conversation line inside its call (C18). */
export const subagentOpenKey = (agentId: string) => `subagent:${agentId}`;

/** The key of an activity group's line. */
export const groupOpenKey = (itemId: string) => `group:${itemId}`;
