/**
 * The source digest of an imported conversation (memory and history D10, M2):
 * SHA-256 over the canonical JSON of its `chat_messages`, never over the
 * rendering, so a later formatter change never reads as a changed chat.
 *
 * The canonical form is pinned for ever, because two Puddle versions must agree
 * on it or a later import would mark every chat as changed. A test pins a known
 * input to its hash (test/history/archive/digest.test.ts). It is the UTF-8
 * bytes of the array of messages written as JSON:
 *
 * - no whitespace between tokens
 * - object keys sorted by UTF-16 code units (`Array.prototype.sort`'s default),
 *   an object being a map, so a duplicate key keeps the last value the parser kept
 * - numbers as `JSON.stringify` writes the parsed double: `1.0` is `1`, `1e3`
 *   is `1000`, `-0` is `0`, and an integer past 2^53 is whatever double it parsed to
 * - strings as `JSON.stringify` writes them: `\"`, `\\`, `\b`, `\f`, `\n`,
 *   `\r`, `\t`, other control characters as `\u00xx` in lower-case hex, a lone
 *   surrogate as `\udxxx` in lower-case hex, and every other character as
 *   itself (so non-ASCII text, U+2028 and `/` are not escaped)
 * - `true`, `false` and `null` as themselves
 *
 * A spooled string is hashed chunk by chunk with the same escapes, never joined.
 *
 * Prefixes: D10 replaces a chat file in place when "the first messages still
 * hash to the old digest". The hash runs over `[m1,m2,...` as the messages
 * arrive. At each message boundary a copy of the running hash takes the closing
 * `]` and gives the digest of exactly the first n messages, the same value a
 * separate pass over those n messages would give. Each prefix keeps 32 bytes.
 */
import { createHash, type Hash } from 'node:crypto';
import { writeCanonicalJson } from './json.js';
import type { JsonValue } from './model.js';

export const DIGEST_PREFIX = 'sha256:';

function format(bytes: Buffer): string {
  return `${DIGEST_PREFIX}${bytes.toString('hex')}`;
}

/** Hashes messages one at a time and answers for the first n of them. */
export class SourceDigest {
  private readonly hash: Hash = createHash('sha256');
  /** `prefixes[n]` is the raw digest of the first n messages. */
  private readonly prefixes: Buffer[] = [createHash('sha256').update('[]').digest()];

  constructor() {
    this.hash.update('[');
  }

  /** Messages added so far. */
  get count(): number {
    return this.prefixes.length - 1;
  }

  async add(message: JsonValue): Promise<void> {
    if (this.count > 0) this.hash.update(',');
    await writeCanonicalJson(message, (text) => {
      this.hash.update(text, 'utf8');
    });
    this.prefixes.push(this.hash.copy().update(']').digest());
  }

  /** `sha256:<hex>` of the first `n` messages (all of them by default). */
  digest(n: number = this.count): string {
    const bytes = this.prefixes[n];
    if (!Number.isInteger(n) || bytes === undefined) throw new RangeError('no such prefix');
    return format(bytes);
  }

  /** Whether the first `n` messages hash to `expected`. False when there are fewer than `n`. */
  prefixMatches(n: number, expected: string): boolean {
    const bytes = Number.isInteger(n) ? this.prefixes[n] : undefined;
    return bytes !== undefined && format(bytes) === expected;
  }
}

/** The digest of every message in `messages`, keeping every prefix. */
export async function digestMessages(
  messages: Iterable<JsonValue> | AsyncIterable<JsonValue>,
): Promise<SourceDigest> {
  const digest = new SourceDigest();
  for await (const message of messages) await digest.add(message);
  return digest;
}

/**
 * Whether the first `n` messages of `messages` hash to `expected`, reading no
 * further than message `n` (M4: "do the first 214 messages of this source hash
 * to this digest").
 */
export async function prefixMatches(
  messages: Iterable<JsonValue> | AsyncIterable<JsonValue>,
  n: number,
  expected: string,
): Promise<boolean> {
  if (!Number.isInteger(n) || n < 0) return false;
  const digest = new SourceDigest();
  if (n > 0) {
    for await (const message of messages) {
      await digest.add(message);
      if (digest.count === n) break;
    }
  }
  return digest.prefixMatches(n, expected);
}
