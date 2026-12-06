import { createHash } from 'node:crypto';

/**
 * The digest that ties a permission prompt to the tool call it is about
 * (roadmap chat-mode 3.2 and 3.10): SHA-256 over a tool input serialised as
 * JSON with every object's keys sorted. The transcript projection computes it
 * for `tool_use.input`, and the prompt hook helper computes the same digest
 * over the hook payload's `tool_input`, so one call matches by content rather
 * than by tool name.
 *
 * Kept free of other imports so the prompt helper can carry an exact copy.
 * Keys sort by UTF-16 code units (`Array.prototype.sort`), arrays keep their
 * order, and values JSON cannot hold behave as in `JSON.stringify`. Input
 * nested deeper than 64 levels has no digest, so a hostile line cannot exhaust
 * the stack.
 */

export const SORTED_KEY_MAX_DEPTH = 64;

/** The canonical JSON text, or null when the value is nested deeper than 64 levels. */
export function sortedKeyJson(value: unknown): string | null {
  const parts: string[] = [];
  const write = (item: unknown, depth: number): boolean => {
    if (item === null || typeof item !== 'object') {
      const text = JSON.stringify(item);
      parts.push(text === undefined ? 'null' : text);
      return true;
    }
    if (depth >= SORTED_KEY_MAX_DEPTH) return false;
    if (Array.isArray(item)) {
      parts.push('[');
      for (let index = 0; index < item.length; index += 1) {
        if (index > 0) parts.push(',');
        const element: unknown = item[index];
        if (element === undefined || typeof element === 'function' || typeof element === 'symbol') {
          parts.push('null');
        } else if (!write(element, depth + 1)) return false;
      }
      parts.push(']');
      return true;
    }
    const record = item as Record<string, unknown>;
    parts.push('{');
    let first = true;
    for (const key of Object.keys(record).sort()) {
      const member = record[key];
      if (member === undefined || typeof member === 'function' || typeof member === 'symbol') {
        continue;
      }
      if (!first) parts.push(',');
      first = false;
      parts.push(JSON.stringify(key), ':');
      if (!write(member, depth + 1)) return false;
    }
    parts.push('}');
    return true;
  };
  return write(value, 0) ? parts.join('') : null;
}

/** Lowercase hex SHA-256 of `sortedKeyJson(value)`, or null when that is null. */
export function sortedKeySha256(value: unknown): string | null {
  const json = sortedKeyJson(value);
  return json === null ? null : createHash('sha256').update(json, 'utf8').digest('hex');
}
