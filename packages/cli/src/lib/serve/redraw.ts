import { inflateSync } from 'node:zlib';
import type { WsServerMessage } from '@puddle/shared';

/** Undo the optional SSH-hop encoding before forwarding ordinary PTY output.
 * A corrupt or missing predecessor must force fresh attachment. */
export class RedrawDecoder {
  private previous?: { session: string; term: string; bytes: Buffer; text: string };

  decode(message: WsServerMessage): WsServerMessage {
    if (message.t !== 'redraw') return message;
    const { session, term } = message;
    let data = message.data;
    let bytes: Buffer;
    if (message.delta) {
      if (!this.previous || this.previous.session !== session || this.previous.term !== term)
        throw new Error('Missing terminal redraw predecessor');
      if (message.splice) {
        const [left, right] = message.splice;
        const previous = this.previous.text;
        if (left + right > previous.length || left + right + data.length > 65536)
          throw new Error('Invalid terminal region');
        data = previous.slice(0, left) + data + previous.slice(previous.length - right);
        bytes = Buffer.from(JSON.stringify(data));
      } else {
        bytes = inflateSync(Buffer.from(data, 'base64'), {
          dictionary: this.previous.bytes,
          maxOutputLength: 65536,
        });
        data = JSON.parse(bytes.toString('utf8')) as string;
        if (typeof data !== 'string') throw new Error('Invalid terminal redraw');
      }
    } else bytes = Buffer.from(JSON.stringify(data));
    this.previous = { session, term, text: data, bytes: Buffer.from(bytes.subarray(-32768)) };
    return { t: 'output', session, term, data };
  }
}
