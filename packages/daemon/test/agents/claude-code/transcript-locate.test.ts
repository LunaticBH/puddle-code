/**
 * Claude Code's transcript lookup tells a passing fault from a missing
 * transcript (memory and history M8a review): the history index must never
 * mark a chat done because a folder could not be read for a moment.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const faults = vi.hoisted(() => ({ readdir: null as string | null, stat: null as string | null }));

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  const fail = (code: string) => Object.assign(new Error(`injected ${code}`), { code });
  return {
    ...real,
    readdir: (async (path: string, ...rest: unknown[]) => {
      if (faults.readdir && String(path).endsWith('projects')) throw fail(faults.readdir);
      return (real.readdir as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof real.readdir,
    stat: (async (path: string, ...rest: unknown[]) => {
      if (faults.stat && String(path).includes('-faulty')) throw fail(faults.stat);
      return (real.stat as (...a: unknown[]) => unknown)(path, ...rest);
    }) as typeof real.stat,
  };
});

const { claudeChatTranscript } =
  await import('../../../src/agents/claude-code/transcript/hooks.js');
const { locateClaudeTranscript } =
  await import('../../../src/agents/claude-code/transcript/locate.js');

const REF = '00000000-0000-4000-8000-0000000000ab';
let config: string;

beforeEach(async () => {
  config = await mkdtemp(join(tmpdir(), 'puddle-claude-locate-'));
});
afterEach(async () => {
  faults.readdir = null;
  faults.stat = null;
  await rm(config, { recursive: true, force: true });
});

const hooks = () => claudeChatTranscript.locate(REF, { config_dir: config });

describe('the chat transcript lookup', () => {
  it('is null for a missing projects folder or transcript', async () => {
    expect(await hooks()).toBeNull();
    await mkdir(join(config, 'projects', '-synthetic'), { recursive: true });
    expect(await hooks()).toBeNull();
  });

  it('rejects, never answers null, when the projects folder cannot be read', async () => {
    await mkdir(join(config, 'projects', '-synthetic'), { recursive: true });
    for (const code of ['EMFILE', 'EACCES', 'EBUSY']) {
      faults.readdir = code;
      await expect(hooks(), code).rejects.toMatchObject({ code });
    }
    // The older lookup keeps its meaning for its other callers: null.
    expect(await locateClaudeTranscript(config, REF)).toBeNull();
  });

  it('rejects for a candidate it cannot check, unless another folder holds the transcript', async () => {
    await mkdir(join(config, 'projects', '-faulty'), { recursive: true });
    faults.stat = 'EMFILE';
    await expect(hooks()).rejects.toMatchObject({ code: 'EMFILE' });
    await mkdir(join(config, 'projects', '-synthetic'), { recursive: true });
    const path = join(config, 'projects', '-synthetic', `${REF}.jsonl`);
    await writeFile(path, '');
    expect(await hooks()).toBe(path);
  });
});
