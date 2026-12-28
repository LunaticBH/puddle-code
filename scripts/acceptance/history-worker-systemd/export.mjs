// A synthetic Claude app export for the history worker systemd check: one
// conversations.json of made-up chats, stored uncompressed in a ZIP. Nothing
// comes from a real export. Shapes follow packages/daemon/test/helpers/claude-export.ts.
import { Buffer } from 'node:buffer';
import { createWriteStream, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { ROOT } from './host.mjs';

/** A word some messages carry, so a search has something to find. */
export const SEARCH_WORD = 'puddlestopmarker';
const MESSAGES = 8;
const MESSAGE_BYTES = 600;
const WORDS = (
  'river stone lantern orchard meadow harbour quill ember thistle copper willow ' +
  'granite maple pebble cobalt saffron juniper marble fennel hazel tundra'
).split(' ');

function messageText(seed, bytes) {
  const words = [];
  let size = 0;
  let n = seed;
  while (size < bytes) {
    n = (n * 1103515245 + 12345) % 2147483648;
    const word = WORDS[n % WORDS.length];
    words.push(word);
    size += word.length + 1;
  }
  if (seed % 7 === 0) words.push(SEARCH_WORD);
  return words.join(' ');
}

const uuid = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const timeAt = (minutes) =>
  new Date(Date.UTC(2026, 2, 3, 10, 0, 0) + minutes * 60_000).toISOString();

function* exportChunks(conversations) {
  let chunk = '[';
  for (let c = 0; c < conversations; c++) {
    const chat = [];
    for (let m = 0; m < MESSAGES; m++) {
      const n = c * MESSAGES + m;
      const text = messageText(n + 1, MESSAGE_BYTES);
      chat.push({
        uuid: uuid(1_000_000 + n),
        sender: m % 2 === 0 ? 'human' : 'assistant',
        created_at: timeAt(n),
        content: [{ type: 'text', text }],
        text,
      });
    }
    chunk +=
      (c ? ',' : '') +
      JSON.stringify({
        uuid: uuid(c + 1),
        name: `Synthetic chat ${c + 1}`,
        created_at: timeAt(c * MESSAGES),
        updated_at: timeAt(c * MESSAGES + MESSAGES),
        chat_messages: chat,
      });
    if (chunk.length > 256 * 1024) {
      yield Buffer.from(chunk);
      chunk = '';
    }
  }
  yield Buffer.from(chunk + ']');
}

/** Writes the export to `file` and returns its size in bytes. */
export async function buildExport(file, conversations) {
  // yazl is a dependency of the daemon package, which writes exports in its tests too.
  const require = createRequire(path.join(ROOT, 'packages', 'daemon', 'package.json'));
  const { ZipFile } = require('yazl');
  const zip = new ZipFile();
  zip.addReadStream(
    Readable.from(exportChunks(conversations), { objectMode: false }),
    'conversations.json',
    { compress: false },
  );
  zip.end();
  await pipeline(zip.outputStream, createWriteStream(file));
  return statSync(file).size;
}
