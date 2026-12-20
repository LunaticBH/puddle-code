/**
 * The puddle-history skill's launcher, `bin/puddle-history` (memory and
 * history F3, SPEC §5 "Past-chat search skill (Claude Code)"), run through a
 * real sh by its full path, as Claude Code wrote it with the skill folder put
 * in. A fake `search.mjs` beside `bin` prints its arguments, so these tests
 * show what the launcher passes on and what it refuses. They do not show
 * whether a skill rule approves it without a question: no real Claude runs.
 * Every child has `windowsHide: true` and a kill timer.
 */
import { spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { prependPathEntry } from '@puddle/shared/node/platform';
import {
  HISTORY_SKILL_FILES,
  HISTORY_SKILL_LAUNCHER,
} from '../../../src/agents/claude-code/skills/puddle-history-assets.js';

const windows = process.platform === 'win32';
const SH = windows ? 'C:\\Program Files\\Git\\bin\\sh.exe' : '/bin/sh';
const BASH = windows ? 'C:\\Program Files\\Git\\bin\\bash.exe' : '/bin/bash';
const shSkip = existsSync(SH) ? '' : ` (skipped: ${SH} is absent)`;
const bashSkip = existsSync(BASH) ? '' : ` (skipped: ${BASH} is absent)`;
const TIMEOUT = 30_000;

/** The launcher's four lines, pinned here independently of its text. */
const NOT_SET_UP =
  'puddle-history: past-chat search is not set up in this session. It works only in Claude sessions that Puddle starts.';
const NOT_ABSOLUTE =
  'puddle-history: PUDDLE_AGENT_HELPER_NODE does not name a Node program by its full path, so past-chat search cannot run.';
const NO_FOLDER =
  'puddle-history: it cannot find its own folder from how it was started, so past-chat search cannot run.';
const NO_SCRIPT =
  'puddle-history: search.mjs is missing from this skill folder, so past-chat search cannot run.';

const FAKE_SEARCH =
  'process.stdout.write(JSON.stringify(process.argv.slice(2)) + "\\n");\nprocess.exitCode = Number(process.env.FAKE_EXIT ?? 0);\n';

const ARGUMENTS = [
  'search',
  'two words',
  "it's",
  '"dq"',
  '$HOME',
  '`id`',
  'a&b',
  'a|b',
  'a;b',
  '-x',
  '',
  'café 日本',
  'puddle://chat/0123456789/00000000-0000-4000-8000-000000000001',
];

let root: string;
let skill: string;
let launcher: string;

function launcherText(): string {
  const file = HISTORY_SKILL_FILES.find((entry) => entry.name === HISTORY_SKILL_LAUNCHER);
  if (file === undefined) throw new Error('no launcher text in the module');
  return file.text;
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'puddle-history-launcher-'));
  skill = join(root, 'skills', 'puddle-history');
  launcher = join(skill, 'bin', 'puddle-history');
  mkdirSync(join(skill, 'bin'), { recursive: true, mode: 0o700 });
  writeFileSync(launcher, launcherText(), { mode: 0o700 });
  writeFileSync(join(skill, 'search.mjs'), FAKE_SEARCH);
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

const slashes = (path: string) => path.replaceAll('\\', '/');
const quote = (word: string) => `'${word.replaceAll("'", "'\\''")}'`;
/** The command line as Claude Code wrote it: the full path in double quotes, then single-quoted words. */
const shortLine = (words: readonly string[], path = launcher) =>
  [`"${slashes(path)}"`, ...words.map(quote)].join(' ');

/** The test's own environment, with the pinned Node set and the given changes. */
function environment(changes: Record<string, string | undefined> = {}): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) if (value !== undefined) env[key] = value;
  env.PUDDLE_AGENT_HELPER_NODE = process.execPath;
  for (const [key, value] of Object.entries(changes)) {
    if (value === undefined) delete env[key];
    else env[key] = value;
  }
  return env;
}

interface Run {
  stdout: string;
  stderr: string;
  code: number | null;
}

function run(
  file: string,
  args: string[],
  env: Record<string, string>,
  cwd: string = root,
): Promise<Run> {
  const child = spawn(file, args, { env, cwd, windowsHide: true });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => (stdout += chunk));
  child.stderr.on('data', (chunk: string) => (stderr += chunk));
  const kill = setTimeout(() => child.kill(), 20_000);
  return new Promise((done, fail) => {
    child.on('error', (error) => {
      clearTimeout(kill);
      fail(error);
    });
    child.on('close', (code) => {
      clearTimeout(kill);
      done({ stdout, stderr, code });
    });
  });
}

const sh = (line: string, env = environment(), cwd?: string) => run(SH, ['-c', line], env, cwd);

describe('the launcher', () => {
  it.skipIf(shSkip !== '')(
    `passes every argument unchanged${shSkip}`,
    async () => {
      const result = await sh(shortLine(ARGUMENTS));
      expect(result.stderr).toBe('');
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(ARGUMENTS);
    },
    TIMEOUT,
  );

  it.skipIf(shSkip !== '')(
    `prints exactly what the long form prints through the same sh${shSkip}`,
    async () => {
      const words = [...ARGUMENTS, '/etc/x'];
      const short = await sh(shortLine(words));
      const long = await sh(
        [`"$PUDDLE_AGENT_HELPER_NODE"`, `"${slashes(join(skill, 'search.mjs'))}"`]
          .concat(words.map(quote))
          .join(' '),
      );
      expect(short.code).toBe(0);
      expect(short.stderr).toBe('');
      expect(short).toEqual(long);
    },
    TIMEOUT,
  );

  it.skipIf(shSkip !== '')(
    `returns the script's exit code${shSkip}`,
    async () => {
      const result = await sh(shortLine(['search', 'x']), environment({ FAKE_EXIT: '3' }));
      expect(result.code).toBe(3);
      expect(JSON.parse(result.stdout)).toEqual(['search', 'x']);
    },
    TIMEOUT,
  );

  for (const [name, value] of [
    ['unset', undefined],
    ['empty', ''],
  ] as const) {
    it.skipIf(shSkip !== '')(
      `refuses PUDDLE_AGENT_HELPER_NODE ${name}, even with a working node on PATH${shSkip}`,
      async () => {
        const env = environment({ PUDDLE_AGENT_HELPER_NODE: value });
        prependPathEntry(env, dirname(process.execPath));
        const result = await sh(shortLine(['search', 'x']), env);
        expect(result.stdout).toBe('');
        expect(result.stderr).toBe(`${NOT_SET_UP}\n`);
        expect(result.code).toBe(1);
      },
      TIMEOUT,
    );
  }

  it.skipIf(shSkip !== '')(
    `refuses a node path that does not exist${shSkip}`,
    async () => {
      const missing = slashes(join(root, 'no-such-node'));
      const result = await sh(
        shortLine(['search', 'x']),
        environment({ PUDDLE_AGENT_HELPER_NODE: missing }),
      );
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(`${NOT_ABSOLUTE}\n`);
      expect(result.code).toBe(1);
    },
    TIMEOUT,
  );

  it.skipIf(shSkip !== '')(
    `refuses a relative node name that exists and is executable in the working folder${shSkip}`,
    async () => {
      const work = join(root, 'work');
      mkdirSync(work);
      writeFileSync(join(work, 'fake-node'), '#!/bin/sh\necho ran\n');
      chmodSync(join(work, 'fake-node'), 0o755);
      const result = await sh(
        shortLine(['search', 'x']),
        environment({ PUDDLE_AGENT_HELPER_NODE: 'fake-node' }),
        work,
      );
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(`${NOT_ABSOLUTE}\n`);
      expect(result.stdout.includes('ran')).toBe(false);
      expect(result.code).toBe(1);
    },
    TIMEOUT,
  );

  // POSIX only: Windows cannot name a folder `C:`, and there `C:/...` is a full path.
  const driveSkip = windows ? ' (skipped: POSIX only, Windows cannot name a folder C:)' : shSkip;
  it.skipIf(driveSkip !== '')(
    `refuses a drive-letter node path that names a file in the working folder${driveSkip}`,
    async () => {
      const work = join(root, 'work');
      mkdirSync(join(work, 'C:'), { recursive: true, mode: 0o700 });
      writeFileSync(join(work, 'C:', 'fake-node'), '#!/bin/sh\necho ran\n');
      chmodSync(join(work, 'C:', 'fake-node'), 0o755);
      const result = await sh(
        shortLine(['search', 'x']),
        environment({ PUDDLE_AGENT_HELPER_NODE: 'C:/fake-node' }),
        work,
      );
      expect(result.stdout.includes('ran')).toBe(false);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(`${NOT_ABSOLUTE}\n`);
      expect(result.code).toBe(1);
    },
    TIMEOUT,
  );

  it.skipIf(shSkip !== '')(
    `accepts the pinned Node written with forward slashes${shSkip}`,
    async () => {
      const result = await sh(
        shortLine(['search', 'x']),
        environment({ PUDDLE_AGENT_HELPER_NODE: slashes(process.execPath) }),
      );
      expect(result.stderr).toBe('');
      expect(result.code).toBe(0);
      expect(JSON.parse(result.stdout)).toEqual(['search', 'x']);
    },
    TIMEOUT,
  );

  it.skipIf(shSkip !== '')(
    `refuses a missing search.mjs and never runs one found elsewhere${shSkip}`,
    async () => {
      rmSync(join(skill, 'search.mjs'));
      const decoy = join(root, 'decoy');
      mkdirSync(decoy);
      writeFileSync(join(decoy, 'search.mjs'), 'process.stdout.write("decoy\\n");\n');
      const env = environment();
      prependPathEntry(env, decoy);
      const result = await sh(shortLine(['search', 'x']), env, decoy);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(`${NO_SCRIPT}\n`);
      expect(result.code).toBe(1);
    },
    TIMEOUT,
  );

  it.skipIf(bashSkip !== '')(
    `refuses a bare $0${bashSkip}`,
    async () => {
      const work = join(root, 'work');
      const sub = join(work, 'sub');
      mkdirSync(sub, { recursive: true });
      writeFileSync(join(work, 'search.mjs'), 'process.stdout.write("decoy\\n");\n');
      // This PATH is the test's own, so bash finds the launcher by name. It stands for no Puddle behaviour.
      const env = environment();
      prependPathEntry(env, join(skill, 'bin'));
      const result = await run(BASH, ['puddle-history', 'search', 'x'], env, sub);
      expect(result.stdout).toBe('');
      expect(result.stdout.includes('decoy')).toBe(false);
      expect(result.stderr).toBe(`${NO_FOLDER}\n`);
      expect(result.code).toBe(1);
    },
    TIMEOUT,
  );
});
