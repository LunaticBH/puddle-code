/**
 * The daemon's own prompt normalisation (peer agents X13, roadmap 3.11). The
 * helper already decodes UTF-16 files and normalises line ends, but the route
 * takes any JSON body, so the daemon checks again before anything is stored or
 * sent: a leading byte order mark is dropped, CRLF and lone CR become LF, and
 * any other C0 control, DEL or C1 control refuses with `prompt_control_bytes`.
 * Tab and LF are kept. The result is at most 60 KiB of UTF-8, else
 * `prompt_too_large`.
 */
import { PEER_ASK_LIMITS } from '@puddle/shared';
import { PeerRouteError } from '../http/routes/agent-peer/guard.js';

// eslint-disable-next-line no-control-regex -- These are the bytes refused.
const CONTROL = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/;

export function normalisePeerPrompt(raw: string): string {
  const text = (raw.startsWith('\ufeff') ? raw.slice(1) : raw).replace(/\r\n?/g, '\n');
  if (CONTROL.test(text)) throw new PeerRouteError('prompt_control_bytes');
  if (text.length === 0) throw new PeerRouteError('invalid_request');
  if (Buffer.byteLength(text, 'utf8') > PEER_ASK_LIMITS.promptBytes)
    throw new PeerRouteError('prompt_too_large');
  return text;
}
