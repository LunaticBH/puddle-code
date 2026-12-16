/**
 * An archive in a temporary profiles folder for the memory and history M4
 * tests: synthetic export ZIPs (`claude-export.ts`), one import at a time run
 * in-process through the product's `runImport`, and a file system that can
 * fail any call. Nothing here touches the real home: every path is under a
 * folder the test made with `mkdtemp`.
 */
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { nodeArchiveFs, type ArchiveFs, type RenameRetry } from '../../src/history/files.js';
import { historyPaths, type HistoryPaths } from '../../src/history/paths.js';
import { createStagingDir } from '../../src/history/import/staging.js';
import {
  runImport,
  type ImportDeps,
  type ImportProgress,
  type ImportSummary,
} from '../../src/history/import/run.js';
import type { ArchiveAccount } from '../../src/history/archive/store.js';
import {
  assistant,
  conversation,
  exportZip,
  human,
  textBlock,
  timeAt,
  uuidFor,
  type ExportZipContents,
} from './claude-export.js';
import type { JsonObject } from '../../src/history/archive/model.js';

export const PROFILE = '0123456789';
/** 16 December 2026, 12:00 UTC: superseded names carry `20261216`. */
export const NOW = Date.UTC(2026, 11, 16, 12, 0, 0);
export const DAY = '20261216';
export const ACCOUNT: ArchiveAccount = { id: 3, label: 'Account three' };

/** A chat with `messages` messages. Its title and text carry markers no report may show. */
export function chat(
  n: number,
  options: {
    messages?: number;
    title?: string;
    text?: (i: number) => string;
    extra?: JsonObject;
  } = {},
): JsonObject {
  const count = options.messages ?? 2;
  const text = options.text ?? ((i: number) => `TEXT-MARKER chat ${n} message ${i}`);
  const messages = [];
  for (let i = 0; i < count; i++) {
    const id = n * 1000 + i;
    messages.push(
      i % 2 === 0 ? human(id, [textBlock(text(i))]) : assistant(id, [textBlock(text(i))]),
    );
  }
  return conversation({
    uuid: uuidFor(n),
    name: options.title ?? `TITLE-MARKER ${n}`,
    created_at: timeAt(n),
    updated_at: timeAt(n + 1),
    chat_messages: messages,
    ...options.extra,
  });
}

export interface ImportRun {
  summary: ImportSummary;
  progress: ImportProgress[];
  /** Entries left in the import's spool folder when `runImport` returned. */
  spoolLeft: string[];
}

export interface ArchiveWorld {
  profilesDir: string;
  paths: HistoryPaths;
  /** Writes an export ZIP and imports it. */
  importExport(
    contents: ExportZipContents,
    options?: {
      deps?: Partial<ImportDeps>;
      account?: ArchiveAccount | null;
      now?: number;
      id?: string;
    },
  ): Promise<ImportRun>;
  /** The chat file of chat `n`. */
  chatPath(n: number): string;
  read(path: string): string;
  /** Names in a folder, sorted, or none when it does not exist. */
  list(dir: string): string[];
  /** Every file name under the profiles folder, relative, sorted. */
  tree(): string[];
  /** The report of import `id`. */
  report(id: string): Record<string, unknown>;
  /** mtimes of every file under `claude-app`, by relative path. */
  mtimes(): Map<string, number>;
  dispose(): void;
}

let imports = 0;

/**
 * A fresh profiles folder. Call `dispose` in `afterEach`. `profilesDirLength`
 * pads its path to that many characters, for the win32 path limit.
 */
export function archiveWorld(options: { profilesDirLength?: number } = {}): ArchiveWorld {
  const top = mkdtempSync(join(tmpdir(), 'puddle-history-archive-'));
  let profilesDir = top;
  if (options.profilesDirLength !== undefined) {
    const pad = options.profilesDirLength - top.length - 1;
    if (pad < 1) throw new Error('the temporary folder is already longer than asked');
    profilesDir = join(top, 'p'.repeat(pad));
    mkdirSync(profilesDir);
  }
  const paths = historyPaths(profilesDir, PROFILE);
  const zips = mkdtempSync(join(tmpdir(), 'puddle-history-zips-'));
  const walk = (dir: string, prefix = ''): string[] => {
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return [];
    }
    const out: string[] = [];
    for (const name of names) {
      const path = join(dir, name);
      const rel = prefix ? `${prefix}/${name}` : name;
      if (statSync(path).isDirectory()) {
        out.push(`${rel}/`, ...walk(path, rel));
      } else out.push(rel);
    }
    return out.sort();
  };
  return {
    profilesDir,
    paths,
    async importExport(contents, options = {}) {
      imports++;
      const id = options.id ?? imports.toString(16).padStart(16, '0');
      const zip = join(zips, `${id}.zip`);
      await exportZip(zip, contents);
      const fs = options.deps?.fs ?? nodeArchiveFs;
      const staging = await createStagingDir(paths, id, nodeArchiveFs);
      const progress: ImportProgress[] = [];
      const deps: ImportDeps = {
        fs,
        platform: process.platform,
        probe: async () => ({ level: 'ok' }),
        retry: noWaitRetry(process.platform),
        clock: () => NOW,
        ...options.deps,
      };
      try {
        const summary = await runImport(
          {
            profilesDir,
            profile: PROFILE,
            importId: id,
            parts: [zip],
            staging: staging.dir,
            account: options.account === undefined ? ACCOUNT : options.account,
            now: options.now ?? NOW,
          },
          { cancelled: false, progress: (value) => progress.push(value) },
          deps,
        );
        return { summary, progress, spoolLeft: readdirSync(staging.spool) };
      } finally {
        rmSync(staging.dir, { recursive: true, force: true });
      }
    },
    chatPath: (n) => join(paths.conversations, `${uuidFor(n)}.md`),
    read: (path) => readFileSync(path, 'utf8'),
    list(dir) {
      try {
        return readdirSync(dir).sort();
      } catch {
        return [];
      }
    },
    tree: () => walk(profilesDir),
    report: (id) =>
      JSON.parse(readFileSync(join(paths.reports, `${id}.json`), 'utf8')) as Record<
        string,
        unknown
      >,
    mtimes() {
      const out = new Map<string, number>();
      for (const rel of walk(paths.claudeApp)) {
        if (!rel.endsWith('/')) out.set(rel, statSync(join(paths.claudeApp, rel)).mtimeMs);
      }
      return out;
    },
    dispose() {
      rmSync(top, { recursive: true, force: true });
      rmSync(zips, { recursive: true, force: true });
    },
  };
}

/** Retries busy renames as win32 would, without waiting. Records each wait. */
export function noWaitRetry(platform: NodeJS.Platform, waits: number[] = []): RenameRetry {
  return {
    platform,
    sleep: async (ms) => {
      waits.push(ms);
    },
  };
}

export type FsCall = keyof ArchiveFs;

/**
 * The node file system with a hook before every call. The hook may throw to
 * fail the call before it happens. `calls` lists each call's name and first path.
 */
export function hookedFs(
  hook: (call: FsCall, args: unknown[]) => void | Promise<void>,
): ArchiveFs & { calls: Array<[FsCall, string]> } {
  const calls: Array<[FsCall, string]> = [];
  const wrap =
    <K extends FsCall>(name: K) =>
    async (...args: unknown[]) => {
      calls.push([name, String(args[0])]);
      await hook(name, args);
      // The real call with the same arguments.
      return (nodeArchiveFs[name] as (...a: unknown[]) => Promise<unknown>)(...args);
    };
  const fs = {
    calls,
    open: wrap('open'),
    rename: wrap('rename'),
    link: wrap('link'),
    copyFile: wrap('copyFile'),
    unlink: wrap('unlink'),
    rm: wrap('rm'),
    mkdir: wrap('mkdir'),
    lstat: wrap('lstat'),
    readdir: wrap('readdir'),
  };
  return fs as unknown as ArchiveFs & { calls: Array<[FsCall, string]> };
}

/** An error with a Node error code. */
export function codeError(code: string): NodeJS.ErrnoException {
  const error = new Error(`injected ${code}`) as NodeJS.ErrnoException;
  error.code = code;
  return error;
}
