import { constants } from 'node:fs';
import { lstat, open, readdir } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { z } from 'zod';
import { withAccountProbe } from '../../accounts/probes.js';
import { agentEnv, execAgent } from '../../agent-process.js';
import { AgentLaunchError } from '../../launch-error.js';

const ref = z.string().uuid();
const recordSchema = z.object({
  sessionId: ref,
  forkParentSessionId: ref.nullable().optional(),
  forkSessionId: ref.nullable().optional(),
  cwd: z.string().min(1).max(4096).refine(isAbsolute),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
  state: z.string().max(40),
  backend: z.string().max(40),
  interactiveLineage: z.boolean().optional(),
  intent: z.string().optional(),
});

export interface ClaudeJob {
  id: string;
  ref: string;
  parentRef: string | null;
  cwd: string;
  createdAt: string;
  updatedAt: string;
  title: string | null;
  state: string;
  backend: string;
}

/** Metadata only, never a claim that a saved native worker is still running. */
export async function claudeJobs(
  configDir: string,
  platform: NodeJS.Platform = process.platform,
): Promise<ClaudeJob[]> {
  const root = join(configDir, 'jobs');
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
    throw error;
  }
  const jobs: ClaudeJob[] = [];
  for (let offset = 0; offset < entries.length; offset += 16) {
    const page = await Promise.all(
      entries.slice(offset, offset + 16).map(async (entry) => {
        if (!entry.isDirectory() || !/^[0-9a-f]{8}$/.test(entry.name)) return null;
        const path = join(root, entry.name, 'state.json');
        let file;
        // Windows has no O_NOFOLLOW (Node leaves the constant undefined there),
        // so a link is refused by lstat and the opened file must be that entry.
        // NTFS file ids exceed 2^53, so they are compared as bigints.
        let entryStats: { ino: bigint; dev: bigint } | null = null;
        try {
          if (platform === 'win32') {
            const linked = await lstat(path, { bigint: true });
            if (linked.isSymbolicLink()) throw new Error('Claude job metadata is unavailable');
            entryStats = linked;
          }
          file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
          throw error;
        }
        try {
          const info = await file.stat();
          const opened = entryStats ? await file.stat({ bigint: true }) : null;
          if (
            !info.isFile() ||
            info.size > 1024 * 1024 ||
            (entryStats &&
              opened &&
              (opened.ino !== entryStats.ino || opened.dev !== entryStats.dev))
          )
            throw new Error('Claude job metadata is unavailable');
          const buffer = Buffer.alloc(info.size + 1);
          let size = 0;
          while (size < buffer.length) {
            const { bytesRead } = await file.read(buffer, size, buffer.length - size, size);
            if (!bytesRead) break;
            size += bytesRead;
          }
          if (size > info.size) throw new Error('Claude job metadata changed while reading');
          const data = recordSchema.parse(JSON.parse(buffer.subarray(0, size).toString('utf8')));
          return {
            id: entry.name,
            ref: data.sessionId,
            cwd: data.cwd,
            parentRef:
              data.interactiveLineage && data.forkSessionId === data.sessionId
                ? (data.forkParentSessionId ?? null)
                : null,
            createdAt: data.createdAt,
            updatedAt: data.updatedAt,
            title: data.intent?.trim().replace(/\s+/g, ' ').slice(0, 80) || null,
            state: data.state,
            backend: data.backend,
          } satisfies ClaudeJob;
        } finally {
          await file.close();
        }
      }),
    );
    for (const job of page) if (job) jobs.push(job);
  }
  return jobs;
}

const liveSchema = z.array(
  z.object({
    kind: z.enum(['interactive', 'background']),
    id: z.string().optional(),
    sessionId: z.string().optional(),
    pid: z.number().int().positive().nullable().optional(),
    cwd: z.string(),
    startedAt: z.number(),
    state: z.string().optional(),
  }),
);

export interface ObservedClaudeJob extends ClaudeJob {
  /** The supervisor keeps its launch identity after /clear changes the live conversation. */
  launchRef: string;
  pid: number | null;
  startedAt: number;
}

/** Fresh native identities, including jobs whose foreground conversation changed. */
export async function observeClaudeJobs(
  configDir: string,
  env?: Record<string, string>,
): Promise<ObservedClaudeJob[]> {
  const saved = await claudeJobs(configDir);
  if (!saved.length) return [];
  try {
    // Counted as account activity (`accounts/probes.ts`).
    const { stdout } = await withAccountProbe(configDir, () =>
      execAgent('claude', ['agents', '--json', '--all'], {
        env: agentEnv({ ...env, CLAUDE_CONFIG_DIR: configDir }),
        timeout: 5000,
        maxBuffer: 1024 * 1024,
      }),
    );
    const observed = liveSchema.parse(JSON.parse(stdout));
    return saved.map((job) => {
      const matches = observed.filter(
        (entry) => entry.kind === 'background' && entry.id === job.id,
      );
      if (matches.length !== 1 || matches[0]!.cwd !== job.cwd || job.backend !== 'daemon')
        throw new Error('Native job identity could not be confirmed');
      const current = matches[0]!;
      const currentRef = ref.parse(current.sessionId);
      return {
        ...job,
        launchRef: job.ref,
        ref: currentRef,
        parentRef: currentRef === job.ref ? job.parentRef : null,
        state: current.state ?? job.state,
        pid: current.pid ?? null,
        startedAt: current.startedAt,
      };
    });
  } catch {
    throw new AgentLaunchError(
      'Cannot inspect the Claude-owned background conversation; refusing a duplicate foreground resume',
    );
  }
}

/** Unavailable evidence must never permit a duplicate foreground resume. */
export async function inspectClaudeJob(
  configDir: string,
  nativeRef: string,
  env?: Record<string, string>,
): Promise<ObservedClaudeJob | null> {
  const matches = (await observeClaudeJobs(configDir, env)).filter((job) => job.ref === nativeRef);
  if (matches.length > 1)
    throw new AgentLaunchError('Claude background conversation identity is ambiguous');
  return matches[0] ?? null;
}
