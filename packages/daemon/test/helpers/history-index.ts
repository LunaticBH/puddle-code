/**
 * A profiles folder for history index tests (memory and history M8a): one
 * profile with one Claude Code account folder inside it, transcripts written
 * by the synthetic transcript builder, and the real worker driving the index.
 * Every reply a test gets is kept, so a test can check none holds a marker.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { z } from 'zod';
import type { HistoryWorkers } from '../../src/history/worker/pool.js';
import type { HistoryTaskContract } from '../../src/history/worker/contract.js';
import type { HistoryRunOptions } from '../../src/history/worker/host.js';
import {
  indexCatchUpContract,
  indexChatSourcesContract,
  type IndexChatSource,
} from '../../src/history/worker/tasks/index-contracts.js';
import { testIndexQueryContract } from './history-index-tasks.js';
import type { ClaudeTranscriptBuilder } from './claude-transcript.js';

export const INDEX_PROFILE = '0123456789';
export const OTHER_PROFILE = 'abcdef0123';
export const AGENT = 'claude-code';
/** The project folder name Claude Code would give the cwd: any name will do. */
export const PROJECT_KEY = 'C--synthetic-project';

export interface IndexWorld {
  top: string;
  profilesDir: string;
  profile: string;
  /** The account folder of account 1, inside the profile. */
  configDir: string;
  transcriptPath(ref: string, configDir?: string): string;
  write(ref: string, builder: ClaudeTranscriptBuilder, configDir?: string): Promise<string>;
  run<I, O, P>(
    contract: HistoryTaskContract<I, O, P>,
    input: I,
    options?: HistoryRunOptions<P>,
  ): Promise<O>;
  /** Every reply, progress value and error code the world's runs saw, as JSON. */
  seen: string[];
  /** Records `sources` as one whole catalogue pass for account 1. */
  sources(
    sources: Omit<IndexChatSource, 'agent' | 'account'>[] | IndexChatSource[],
  ): Promise<unknown>;
  catchUp(source?: number | null): Promise<z.infer<typeof indexCatchUpContract.output>>;
  /** Catches up every source until no work is left, at most `limit` calls. */
  catchUpAll(limit?: number): Promise<Array<z.infer<typeof indexCatchUpContract.output>>>;
  query(
    match: string | null,
    record?: { key: string; uuid: string },
  ): Promise<z.infer<typeof testIndexQueryContract.output>>;
  /** Drains the world's worker, so nothing holds its files, then removes its folder. */
  dispose(): Promise<void>;
}

let sweeps = 0;

/**
 * A world in a fresh temporary folder, or in `profilesDir` when given (an
 * archive world's), which `dispose` then leaves to its owner.
 */
export function indexWorld(
  pool: HistoryWorkers,
  options: { profile?: string; profilesDir?: string } = {},
): IndexWorld {
  const profile = options.profile ?? INDEX_PROFILE;
  const top = options.profilesDir ?? mkdtempSync(join(tmpdir(), 'puddle-history-index-'));
  const profilesDir = options.profilesDir ?? join(top, 'profiles');
  const configDir = join(profilesDir, profile, 'accounts', AGENT, 'one');
  mkdirSync(configDir, { recursive: true });
  const seen: string[] = [];
  const transcriptPath = (ref: string, dir = configDir) =>
    join(dir, 'projects', PROJECT_KEY, `${ref}.jsonl`);
  const run = async <I, O, P>(
    contract: HistoryTaskContract<I, O, P>,
    input: I,
    options: HistoryRunOptions<P> = {},
  ): Promise<O> => {
    try {
      const reply = await pool.run(profile, contract, input, {
        ...options,
        onProgress: (value) => {
          seen.push(JSON.stringify(value));
          options.onProgress?.(value);
        },
      });
      seen.push(JSON.stringify(reply));
      return reply;
    } catch (error) {
      seen.push(JSON.stringify({ error: String(error), ...(error as object) }));
      throw error;
    }
  };
  const world: IndexWorld = {
    top,
    profilesDir,
    profile,
    configDir,
    transcriptPath,
    seen,
    async write(ref, builder, dir = configDir) {
      const path = transcriptPath(ref, dir);
      mkdirSync(join(dir, 'projects', PROJECT_KEY), { recursive: true });
      await builder.write(path);
      return path;
    },
    run,
    sources(sources) {
      sweeps += 1;
      return run(indexChatSourcesContract, {
        profilesDir,
        profile,
        sweep: sweeps,
        accounts: [{ id: 1, agent: AGENT, configDir }],
        sources: sources.map((source) => ({ agent: AGENT, account: 1, ...source })),
        last: true,
      });
    },
    catchUp: (source = null) => run(indexCatchUpContract, { profilesDir, profile, source }),
    async catchUpAll(limit = 64) {
      const replies = [];
      for (let i = 0; i < limit; i++) {
        const reply = await world.catchUp(null);
        replies.push(reply);
        if (reply.outcome === 'none' || reply.state !== 'ready') return replies;
      }
      throw new Error('catch-up did not finish');
    },
    query: (match, record) =>
      run(testIndexQueryContract, { profilesDir, profile, match, ...(record ? { record } : {}) }),
    async dispose() {
      await pool.drain();
      if (options.profilesDir === undefined) rmSync(top, { recursive: true, force: true });
    },
  };
  return world;
}
