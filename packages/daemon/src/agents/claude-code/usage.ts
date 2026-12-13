import { open, stat } from 'node:fs/promises';
import type { Stats } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';
import type {
  AgentUsage,
  AgentUsageSplit,
  FileCredit,
  UsageAttribution,
  UsageCredit,
} from '../adapter.js';
import { transcriptEntries, transcriptRef } from './transcript-files.js';
import { addUsage, emptyUsage, recordTime, recordUsage, UsageRecord } from './usage-record.js';

const CHUNK_BYTES = 64 * 1024;
const CACHE_ACCOUNTS = 16;
const CACHE_FILES = 4096;
const fingerprint = (s: Stats) => `${s.dev}:${s.ino}:${s.size}:${s.mtimeMs}:${s.ctimeMs}`;

/**
 * One file's counted records. A file credited whole keeps them all in `own`,
 * whichever total the credit puts them in, so a whole credit that changes
 * between own and shared needs no read. A file credited record by record keeps
 * the asking account's two parts, valid only for the same credit key.
 */
interface FileUsage {
  own: AgentUsage;
  shared: AgentUsage;
}
const WHOLE = 'whole';
const OWN_FILE: FileCredit = { whole: 'own', key: 'own' };
const caches = new Map<
  string,
  Map<string, { fingerprint: string; key: string; usage: FileUsage }>
>();
const active = new Map<
  string,
  { attribution: UsageAttribution | undefined; scan: Promise<AgentUsageSplit | null> }
>();

/**
 * Coalesce concurrent account reads. No append-only assumption or transcript retention.
 * Without `attribution` every transcript the account reads is its own, as before
 * K18. With it, each file or record counts as the account's own, as shared
 * between it and other accounts (`shared`), or not at all.
 */
export function claudeUsage(
  configDir: string,
  attribution?: UsageAttribution,
): Promise<AgentUsageSplit | null> {
  const pending = active.get(configDir);
  if (pending && pending.attribution === attribution) return pending.scan;
  // A different question waits for the running scan, so one scan at a time uses the cache.
  const before = pending?.scan.catch(() => null) ?? Promise.resolve(null);
  const scan = before
    .then(() => scanUsage(configDir, attribution))
    .finally(() => {
      if (active.get(configDir)?.scan === scan) active.delete(configDir);
    });
  active.set(configDir, { attribution, scan });
  return scan;
}

async function scanUsage(
  configDir: string,
  attribution: UsageAttribution | undefined,
): Promise<AgentUsageSplit | null> {
  const cache = caches.get(configDir) ?? new Map();
  caches.delete(configDir);
  caches.set(configDir, cache);
  while (caches.size > CACHE_ACCOUNTS) caches.delete(caches.keys().next().value!);
  const live = new Set<string>();
  const total: FileUsage = { own: emptyUsage(), shared: emptyUsage() };
  for await (const { path, linked } of transcriptEntries(configDir)) {
    live.add(path);
    const credit = attribution?.file(transcriptRef(path), linked) ?? OWN_FILE;
    // Another account's conversation: not opened, and its cached reading stays.
    if ('whole' in credit && credit.whole === 'other') continue;
    const creditKey = 'whole' in credit ? WHOLE : credit.key;
    const file = await open(path, 'r').catch(() => null);
    if (!file) {
      cache.delete(path);
      continue;
    }
    try {
      const before = await file.stat();
      if (!before.isFile()) continue;
      const key = fingerprint(before);
      const cached = cache.get(path);
      if (cached?.fingerprint === key && cached.key === creditKey) {
        addFile(total, cached.usage, credit);
        continue;
      }
      const usage = await readUsage(file, before.size, 'at' in credit ? credit.at : null);
      addFile(total, usage, credit);
      const current = await stat(path).catch(() => null);
      // A writer can append/replace/truncate during a read. Never cache the
      // partial observation as the new file, including same-size replacements.
      if (current && fingerprint(current) === key && fingerprint(await file.stat()) === key) {
        cache.delete(path);
        cache.set(path, { fingerprint: key, key: creditKey, usage });
        while (cache.size > CACHE_FILES) cache.delete(cache.keys().next().value!);
      } else cache.delete(path);
    } catch {
      cache.delete(path);
    } finally {
      await file.close();
    }
  }
  for (const path of cache.keys()) if (!live.has(path)) cache.delete(path);
  if (!cache.size) caches.delete(configDir);
  if (!live.size) return null;
  return attribution ? { ...total.own, shared: total.shared } : total.own;
}

function addFile(total: FileUsage, usage: FileUsage, credit: FileCredit): void {
  if ('at' in credit) {
    addUsage(total.own, usage.own);
    addUsage(total.shared, usage.shared);
  } else if (credit.whole === 'own') addUsage(total.own, usage.own);
  else if (credit.whole === 'shared') addUsage(total.shared, usage.own);
}

/**
 * One fixed-size read at a time; growing writers cannot extend this observation.
 * With `at`, each counted record goes where its time puts it. Without, all are `own`.
 */
async function readUsage(
  file: Awaited<ReturnType<typeof open>>,
  size: number,
  at: ((time: number | null) => UsageCredit) | null,
): Promise<FileUsage> {
  const total: FileUsage = { own: emptyUsage(), shared: emptyUsage() };
  const count = (usage: AgentUsage, time: () => number | null) => {
    if (!usage.message_count) return;
    const credit = at ? at(time()) : 'own';
    if (credit !== 'other') addUsage(total[credit], usage);
  };
  const buffer = Buffer.allocUnsafe(CHUNK_BYTES);
  const decoder = new StringDecoder('utf8');
  let small = '',
    large: UsageRecord | undefined;
  const consume = async (piece: string, end: boolean) => {
    if (!large && small.length + piece.length <= CHUNK_BYTES) small += piece;
    else {
      if (!large) {
        large = new UsageRecord();
        await large.write(small);
        small = '';
      }
      await large.write(piece);
    }
    if (!end) return;
    if (large) {
      const record = large;
      count(await record.finish(), () => record.time);
      record.dispose();
      large = undefined;
    } else {
      try {
        const value: unknown = JSON.parse(small);
        count(recordUsage(value), () => recordTime(value));
      } catch {
        /* Partial/malformed native JSONL records do not hide later rows. */
      }
    }
    small = '';
  };
  try {
    for (let position = 0; position < size;) {
      const { bytesRead } = await file.read(
        buffer,
        0,
        Math.min(buffer.length, size - position),
        position,
      );
      if (!bytesRead) break;
      position += bytesRead;
      const text = decoder.write(buffer.subarray(0, bytesRead));
      let start = 0,
        end: number;
      while ((end = text.indexOf('\n', start)) >= 0) {
        await consume(text.slice(start, end), true);
        start = end + 1;
      }
      await consume(text.slice(start), false);
    }
    await consume(decoder.end(), true);
    return total;
  } finally {
    large?.dispose();
  }
}
