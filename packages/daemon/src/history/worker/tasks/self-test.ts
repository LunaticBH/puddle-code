/**
 * The self-test task (memory and history M3): proves the native and bundled
 * modules the history worker needs load inside a worker process, in every
 * layout (`scripts/build-tarball.mjs` runs it against the staged archive).
 */
import Database from 'better-sqlite3';
import yauzl from 'yauzl';
import { defineTask } from '../contract.js';
import { historyWorkerId } from '../port.js';
import { selfTestContract } from './contracts.js';

/** The smallest ZIP: an end of central directory record and no entries. */
const EMPTY_ZIP = Buffer.from([0x50, 0x4b, 0x05, 0x06, ...new Array<number>(18).fill(0)]);

export const selfTestTask = defineTask({
  contract: selfTestContract,
  async run() {
    const db = new Database(':memory:');
    let sqlite: string;
    let fts5 = true;
    try {
      sqlite = (db.prepare('select sqlite_version() as version').get() as { version: string })
        .version;
      try {
        db.exec("create virtual table probe using fts5(body); insert into probe values ('ok')");
      } catch {
        fts5 = false;
      }
    } finally {
      db.close();
    }
    const zip = await new Promise<boolean>((resolve) => {
      yauzl.fromBuffer(EMPTY_ZIP, { lazyEntries: true }, (error, opened) => {
        if (error || !opened) {
          resolve(false);
          return;
        }
        const empty = opened.entryCount === 0;
        opened.close();
        resolve(empty);
      });
    });
    return { sqlite, fts5, zip, workerId: historyWorkerId(), pid: process.pid };
  },
});
