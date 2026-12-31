import { deflateSync } from 'node:zlib';
import type { WsServerMessage } from '@puddle/shared';

type Output = Extract<WsServerMessage, { t: 'output' }>;

/** One bounded dictionary per SSH socket. Only successive live frames from
 * the very same attachment can refer to one another. Auth, stdin, status,
 * history and other terminals never enter its compression context. */
export class RedrawEncoder {
  private previous?: { viewer: symbol; bytes: Buffer; text: string };

  encode(viewer: symbol, message: Output, regions = false): WsServerMessage {
    if (message.data.length < 384 || message.data.length > 65536) return message;
    // JSON escaping preserves even an unpaired UTF-16 surrogate at a chunk edge.
    const bytes = Buffer.from(JSON.stringify(message.data));
    if (bytes.length > 65536) return message;
    const dictionary = this.previous?.viewer === viewer ? this.previous.bytes : null;
    const prior = this.previous?.text;
    this.previous = { viewer, text: message.data, bytes: Buffer.from(bytes.subarray(-32768)) };
    const { session, term } = message;
    if (dictionary) {
      // For cursor-addressed redraws, send the exact changed region between
      // identical prefix and suffix. Preserve every control sequence on decode.
      if (regions && prior) {
        const data = message.data;
        const length = Math.min(data.length, prior.length);
        let left = 0;
        let right = 0;
        while (left < length && prior[left] === data[left]) left++;
        while (left + right < length && prior.at(-1 - right) === data.at(-1 - right)) right++;
        const patch = data.slice(left, data.length - right);
        if (
          patch.length < 128 &&
          patch.length + 24 < deflateSync(bytes, { level: 1, dictionary }).length * 1.33
        )
          return { t: 'redraw', session, term, delta: true, splice: [left, right], data: patch };
      }
      // zlib checks both the dictionary ID and output checksum. Keep the
      // ordinary per-message compression path for unrelated output.
      const patch = deflateSync(bytes, { level: 1, dictionary });
      if (
        patch.length * 4 < bytes.length &&
        patch.length * 1.4 < deflateSync(bytes, { level: 1 }).length
      )
        return { t: 'redraw', session, term, delta: true, data: patch.toString('base64') };
    }
    return { t: 'redraw', session, term, delta: false, data: message.data };
  }
}
