import { spawnSync } from 'node:child_process';
import {
  chmodSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  truncateSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { CLAUDE_CONTINUE_GUIDE } from '../../src/agents/claude-code/continue.js';
import { claudeProjectKey } from '../../src/agents/claude-code/launch-settings.js';
import {
  CONTINUE_ARTIFACTS_DIR,
  CONTINUE_ARTIFACTS_FILE,
  CONTINUE_GUIDE_FILE,
  CONTINUE_HANDOFF_FILE,
  CONTINUE_HISTORY_DIR,
  CONTINUE_INDEX_FILE,
  CONTINUE_OUTLINE_FILE,
  CONTINUE_PARTS_DIR,
  CONTINUE_PROGRESS_FILE,
  CONTINUE_TRANSCRIPT_FILE,
  continueArtifactsPath,
  continueOutlinePath,
  continuePartPath,
} from '../../src/history/continue/layout.js';
import { CONTINUE_SOURCE_BYTES } from '../../src/history/continue/limits.js';
import {
  CONTINUE_SOURCE_FILE,
  continueSourceText,
  type ContinueSource,
} from '../../src/history/continue/source.js';
import { CHAT_ARTIFACT_INDEX } from '../../src/worktrees/chat-project.js';

/**
 * The owner-run check of a continued project (memory and history M20). Every
 * fixture is synthetic, in a temporary folder. The script is imported lazily,
 * so the canary guard (test 5) runs even before the script exists.
 */
const SCRIPT = fileURLToPath(new URL('../../scripts/continue-check.mjs', import.meta.url));
const load = () => import(pathToFileURL(SCRIPT).href);

const WIN = process.platform === 'win32';
const ROOT_USER = typeof process.getuid === 'function' && process.getuid() === 0;

const LINE = /^[a-z0-9 .'()-]+: (true|false|[0-9]+)$/;
const REFUSALS = new Set([
  'continue-check: usage: continue-check.mjs <project folder> [--transcripts <folder>]...',
  'continue-check: at most 4 transcript folders',
  "continue-check: give each folder without a '..' part",
  'continue-check: the project folder was not found',
  'continue-check: the project folder is not a folder',
  'continue-check: the project folder is a link or is reached through one',
  'continue-check: this folder is not a continued project',
  'continue-check: the project folder could not be read',
  'continue-check: a transcript folder was not found',
  'continue-check: a transcript folder is not a folder',
  'continue-check: a transcript folder could not be read',
  'continue-check: stopped by an unexpected error',
]);

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function scratch(): string {
  const dir = realpathSync.native(mkdtempSync(join(tmpdir(), 'puddle-continue-check-')));
  dirs.push(dir);
  return dir;
}

interface Run {
  status: number | null;
  stdout: string;
  stderr: string;
}

function run(args: string[]): Run {
  const result = spawnSync(process.execPath, [SCRIPT, ...args], {
    encoding: 'utf8',
    env: { PATH: process.env.PATH },
    windowsHide: true,
    timeout: 60000,
    maxBuffer: 64 * 1024 * 1024,
  });
  return { status: result.status, stdout: result.stdout, stderr: result.stderr };
}

/** Fails on a canary, a temporary root in any spelling, or a line of the wrong shape. */
function expectClean(output: string, roots: string[]): void {
  if (/canary/i.test(output)) throw new Error('the output holds the canary');
  const lower = output.toLowerCase();
  for (const root of roots) {
    for (const form of [root, root.replace(/\\/g, '/'), root.replace(/\//g, '\\')]) {
      if (output.includes(form) || lower.includes(form.toLowerCase()))
        throw new Error('the output holds a temporary path');
    }
  }
  const lines = output.split('\n');
  if (lines.at(-1) === '') lines.pop();
  for (const [index, line] of lines.entries()) {
    if (index === 0 && line === 'continue-check 1') continue;
    if (REFUSALS.has(line)) continue;
    if (!LINE.test(line)) throw new Error(`line ${index + 1} has the wrong shape`);
  }
}

function linkFolder(target: string, path: string): void {
  symlinkSync(target, path, WIN ? 'junction' : 'dir');
}

/** A file link, or false when Windows refuses it without the privilege. */
function linkFile(target: string, path: string): boolean {
  try {
    symlinkSync(target, path, 'file');
    return true;
  } catch (error) {
    if (WIN && (error as NodeJS.ErrnoException).code === 'EPERM') return false;
    throw error;
  }
}

function write(path: string, text: string | Buffer): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
}

function source(overrides: Partial<ContinueSource> = {}): ContinueSource {
  return {
    version: 1,
    complete: true,
    uuid: '00000000-0000-4000-8000-000000000001',
    source_digest: `sha256:${'a'.repeat(64)}`,
    archive_format: 1,
    title: 'A synthetic chat',
    title_cut: false,
    messages: 10,
    parts: 3,
    outline_files: 1,
    tokens: 1000,
    artifacts: {
      to_pull: { app_artifact: 1, claude_code_artifact: 0, other: 2 },
      recovered: 1,
      held: 0,
      too_large: 0,
      missing: 0,
    },
    transcript_bytes: 2000,
    transcript_sha256: 'b'.repeat(64),
    built_at: '2026-12-20T10:00:00.000Z',
    ...overrides,
  };
}

interface ProjectOptions {
  source?: ContinueSource;
  text?: string;
  progress?: string;
  handoff?: string;
  index?: string;
  artifactRows?: number;
}

/** Writes a continued project the way the builder names its files. */
function continuedProject(project: string, options: ProjectOptions = {}): void {
  const text = options.text ?? 'synthetic text';
  const record = options.source ?? source();
  write(join(project, CONTINUE_SOURCE_FILE), continueSourceText(record));
  for (let n = 1; n <= record.parts; n++) write(join(project, continuePartPath(n)), `${text}\n`);
  for (let k = 1; k <= record.outline_files; k++)
    write(join(project, continueOutlinePath(k)), `${text}\n`);
  write(join(project, CONTINUE_TRANSCRIPT_FILE), `${text}\n`);
  write(join(project, CONTINUE_GUIDE_FILE), `${text}\n`);
  if (options.progress !== undefined)
    write(join(project, CONTINUE_PROGRESS_FILE), options.progress);
  if (options.handoff !== undefined) write(join(project, CONTINUE_HANDOFF_FILE), options.handoff);
  if (options.index !== undefined) write(join(project, CONTINUE_INDEX_FILE), options.index);
  const rows = options.artifactRows ?? 0;
  if (rows > 0) {
    const lines = [
      '| Row | Kind | Title | Message | Link | Type | Here |',
      '| --- | --- | --- | --- | --- | --- | --- |',
    ];
    for (let row = 1; row <= rows; row++)
      lines.push(`| ${row} | app artifact | ${text} | 1 |  | html | to pull |`);
    write(join(project, CONTINUE_ARTIFACTS_FILE), `${lines.join('\n')}\n`);
  }
}

interface Read {
  path: string;
  offset?: number;
  limit?: number;
}

/** Writes one transcript file of JSON lines, each holding one Read block. */
function transcript(file: string, reads: Read[], extra: string[] = [], text = 'synthetic'): void {
  const lines = reads.map((read) =>
    JSON.stringify({
      type: 'assistant',
      message: {
        role: 'assistant',
        content: [
          { type: 'text', text },
          {
            type: 'tool_use',
            id: 'toolu_1',
            name: 'Read',
            input: {
              file_path: read.path,
              ...(read.offset === undefined ? {} : { offset: read.offset }),
              ...(read.limit === undefined ? {} : { limit: read.limit }),
            },
          },
        ],
      },
    }),
  );
  write(file, `${[...lines, ...extra].join('\n')}\n`);
}

const PROGRESS_KNOWN = [
  '<!-- puddle:progress -->',
  '# Progress',
  '',
  '## Read the record',
  '',
  `- [x] ${continueOutlinePath(1)}`,
  `- [X] ${continuePartPath(1)}`,
  `- [ ] ${continuePartPath(2)}`,
  `- [ ] ${continuePartPath(3)}`,
  '',
  '## Artifacts and links',
  '',
  '- [x] Row 1 (app artifact, to pull): Link (not readable: not found on this account, 2026-12-20)',
  '- [x] Row 2 (other, to pull): Link (not readable: the user declined, 2026-12-20)',
  '- [ ] Row 3 (other, to pull): Link',
  '',
  '## Hand-off',
  '',
  '- [ ] HANDOFF.md',
  '',
].join('\n');

const HANDOFF_KNOWN = [
  '# Hand-off',
  '',
  '# Goal',
  'text',
  '## Where things stand:',
  '### decisions and why',
  '```',
  '## What is running and where',
  '```',
  '## Open threads',
  '#### Next steps',
  '',
].join('\n');

const INDEX_KNOWN = [
  CHAT_ARTIFACT_INDEX.trimEnd(),
  '| One | artifacts/pulled-1.html |  |  |',
  '| Two | artifacts/copy.md |  |  |',
  '| Three |  |  |  |',
  '',
].join('\n');

/** Test 3's project and its transcript folder. Returns the arguments to run. */
function knownProject(root: string): string[] {
  const project = join(root, 'project');
  continuedProject(project, {
    progress: PROGRESS_KNOWN,
    handoff: HANDOFF_KNOWN,
    index: INDEX_KNOWN,
    artifactRows: 3,
  });
  write(join(project, CONTINUE_ARTIFACTS_DIR, 'pulled-1.html'), '<p>synthetic</p>\n');
  write(join(project, 'docs', 'a.md'), 'synthetic\n');
  write(join(project, 'docs', 'b.csv'), 'a,b\n');
  const key = claudeProjectKey(project)!;
  const store = join(root, 'store', key);
  transcript(
    join(store, '00000000-0000-4000-8000-00000000aaaa.jsonl'),
    [
      { path: join(project, continuePartPath(1)) },
      { path: join(project, continuePartPath(1)), offset: 10 },
      { path: join(project, continuePartPath(2)) },
      { path: join(project, continueOutlinePath(1)) },
      { path: join(root, 'elsewhere', 'history', 'parts', 'part-0003.md') },
    ],
    ['this line is not JSON'],
  );
  return [project, '--transcripts', store];
}

const KNOWN_OUTPUT = [
  'continue-check 1',
  'source whole: true',
  'source parts: 3',
  'source messages: 10',
  'source outline files: 1',
  'source artifacts to pull app artifact: 1',
  'source artifacts to pull claude code artifact: 0',
  'source artifacts to pull other: 2',
  'source artifacts recovered: 1',
  'source artifacts held: 0',
  'source artifacts too large: 0',
  'source artifacts missing: 0',
  'part files: 3',
  'outline files: 1',
  'history listing cut: false',
  'transcript file present: true',
  'guide file present: true',
  'progress read: true',
  'progress mark present: true',
  'progress items ticked: 4',
  'progress items unticked: 4',
  'progress record ticked: 2',
  'progress record unticked: 2',
  'progress artifacts ticked: 2',
  'progress artifacts unticked: 1',
  'progress hand-off ticked: 0',
  'progress hand-off unticked: 1',
  'progress items outside the known sections: 0',
  'progress not readable: 2',
  'progress not readable not found: 1',
  'progress not readable declined: 1',
  'progress not readable other: 0',
  "progress ended at the user's request: 0",
  'handoff exists: true',
  'handoff over the size bound: false',
  'handoff read: true',
  'handoff goal: true',
  'handoff where things stand: true',
  'handoff decisions and why: true',
  'handoff data and figures given in the chat: false',
  'handoff what is running and where: false',
  'handoff open threads: true',
  'handoff next steps: true',
  'handoff other headings: 1',
  'index read: true',
  'index header present: true',
  'index rows: 3',
  'index rows with a local file: 2',
  'index rows without a local file: 1',
  'index lines too long: 0',
  'artifact rows: 3',
  'artifacts files: 1',
  'artifacts pulled files: 1',
  'artifacts links: 0',
  'artifacts listing cut: false',
  'docs present: true',
  'docs files: 2',
  'docs markdown files: 1',
  'docs csv files: 1',
  'docs links: 0',
  'docs listing cut: false',
  'transcripts given: 1',
  'transcript folders named after the project: 1',
  'transcript files: 1',
  'transcript files not readable: 0',
  'transcript links skipped: 0',
  'transcript lines: 6',
  'transcript lines not json: 1',
  'transcript lines too long: 0',
  'transcripts cut: false',
  'read calls on parts: 3',
  'read calls on parts with offset or limit: 1',
  'parts read at least once: 2',
  'parts read more than once: 1',
  'outline reads: 1',
  'transcript file reads: 0',
  'read calls the check could not place: 1',
  'part-0001.md reads: 2',
  'part-0002.md reads: 1',
  'part-0003.md reads: 0',
];

/** Test 4's project: every name and text line the owner could choose holds the canary. */
function canaryProject(root: string): string[] {
  const project = join(root, 'CANARY-project');
  const text = 'CANARY text line';
  continuedProject(project, {
    source: source({ title: 'CANARY title' }),
    text,
    progress: [
      '<!-- puddle:progress -->',
      '# CANARY progress',
      '## CANARY section',
      '- [ ] CANARY outside item',
      '## Read the record',
      '- [x] CANARY record item',
      '## Artifacts and links',
      '- [x] CANARY item (not readable: CANARY not found, 2026-12-20)',
      "- [x] CANARY item (ended at the user's request, 2026-12-20)",
      'CANARY plain line',
      '',
    ].join('\n'),
    handoff: ['# CANARY heading', '## Goal', 'CANARY body', '## CANARY other', ''].join('\n'),
    index: `${CHAT_ARTIFACT_INDEX}| CANARY title | artifacts/CANARY.bin | CANARY link | CANARY account |\n`,
    artifactRows: 2,
  });
  write(join(project, 'artifacts', 'CANARY.bin'), 'CANARY\n');
  write(join(project, 'artifacts', 'CANARY-folder', 'CANARY.txt'), 'CANARY\n');
  write(join(project, 'docs', 'CANARY.md'), 'CANARY\n');
  write(join(project, 'docs', 'CANARY-dir', 'CANARY.csv'), 'CANARY,CANARY\n');
  write(join(root, 'CANARY-outside', 'CANARY.md'), 'CANARY\n');
  linkFolder(join(root, 'CANARY-outside'), join(project, 'docs', 'CANARY-link'));
  write(join(project, 'CANARY.txt'), 'CANARY\n');

  const store = join(root, 'CANARY-store');
  const reads = [
    { path: join(project, continuePartPath(1)) },
    { path: join(project, 'history', 'parts', 'CANARY.md') },
    { path: join(root, 'CANARY-elsewhere', 'CANARY.md') },
  ];
  transcript(join(store, 'CANARY-top.jsonl'), reads, ['CANARY not json'], 'CANARY text');
  transcript(join(store, 'CANARY-ref', 'subagents', 'agent-CANARY.jsonl'), reads, [], 'CANARY');
  return [project, '--transcripts', store];
}

function notContinued(root: string, name: string): string {
  const project = join(root, name);
  mkdirSync(project, { recursive: true });
  return project;
}

describe('continue-check.mjs', () => {
  it('names match the daemon (test 1)', async () => {
    const { NAMES, LIMITS, partPath } = await load();
    expect(NAMES.history).toBe(CONTINUE_HISTORY_DIR);
    expect(NAMES.parts).toBe(CONTINUE_PARTS_DIR);
    expect(NAMES.transcript).toBe(CONTINUE_TRANSCRIPT_FILE);
    expect(NAMES.outline).toBe(CONTINUE_OUTLINE_FILE);
    expect(NAMES.artifactsFile).toBe(CONTINUE_ARTIFACTS_FILE);
    expect(NAMES.progress).toBe(CONTINUE_PROGRESS_FILE);
    expect(NAMES.guide).toBe(CONTINUE_GUIDE_FILE);
    expect(NAMES.artifacts).toBe(CONTINUE_ARTIFACTS_DIR);
    expect(NAMES.index).toBe(CONTINUE_INDEX_FILE);
    expect(NAMES.handoff).toBe(CONTINUE_HANDOFF_FILE);
    expect(NAMES.source).toBe(CONTINUE_SOURCE_FILE);
    expect(LIMITS.sourceBytes).toBe(CONTINUE_SOURCE_BYTES);
    expect(partPath(1)).toBe(continuePartPath(1));
    expect(partPath(10000)).toBe(continuePartPath(10000));
    expect(NAMES.outline).toBe(continueOutlinePath(1));
    expect(`${NAMES.history}/OUTLINE-2.md`).toBe(continueOutlinePath(2));
    expect(`${NAMES.history}/artifacts-2.md`).toBe(continueArtifactsPath(2));
    expect(NAMES.indexHeader).toBe(CHAT_ARTIFACT_INDEX.split('\n')[2]);
  });

  it('headings match the guide (test 2)', async () => {
    const { HANDOFF_HEADINGS } = await load();
    const start = CLAUDE_CONTINUE_GUIDE.indexOf('Use these headings');
    expect(start).toBeGreaterThan(-1);
    const sentence = CLAUDE_CONTINUE_GUIDE.slice(start, CLAUDE_CONTINUE_GUIDE.indexOf('.', start));
    const names = sentence
      .slice(sentence.indexOf(': ') + 2)
      .split(', ')
      .map((name) => name.toLowerCase());
    expect(names).toHaveLength(7);
    expect([...HANDOFF_HEADINGS]).toEqual(names);
  });

  it('prints known counts (test 3)', () => {
    const root = scratch();
    const result = run(knownProject(root));
    expect(result.stderr).toBe('');
    expect(result.status).toBe(0);
    expect(result.stdout).toBe(`${KNOWN_OUTPUT.join('\n')}\n`);
    expectClean(result.stdout, [root]);
  });

  it('keeps canaries out (test 4)', () => {
    const root = scratch();
    const result = run(canaryProject(root));
    expect(result.status).toBe(0);
    expectClean(result.stdout + result.stderr, [root]);
    expect(result.stdout).toContain('transcript files: 2\n');
  });

  it('the canary check catches a canary (test 5, a guard that passes before the script)', () => {
    const root = WIN ? 'C:\\Temp\\puddle-continue-check-x' : '/tmp/puddle-continue-check-x';
    expect(() => expectClean('x CANARY y', [])).toThrow();
    expect(() => expectClean('canary', [])).toThrow();
    expect(() => expectClean(`a: ${root}`, [root])).toThrow();
    expect(() => expectClean(`a: ${root.replace(/\\/g, '/')}`, [root])).toThrow();
    expect(() => expectClean(`a: ${root.replace(/\//g, '\\')}`, [root])).toThrow();
    expect(() => expectClean(`a: ${root.toLowerCase()}`, [root])).toThrow();
    expect(() => expectClean('continue-check 1\nhandoff goal: maybe\n', [])).toThrow();
    expect(() => expectClean('continue-check 1\nhandoff goal: true\n', [])).not.toThrow();
  });

  it('every stdout line has the fixed shape (test 6)', () => {
    for (const make of [knownProject, canaryProject]) {
      const root = scratch();
      const result = run(make(root));
      expect(result.status).toBe(0);
      const lines = result.stdout.split('\n');
      expect(lines.pop()).toBe('');
      expect(lines[0]).toBe('continue-check 1');
      for (const line of lines.slice(1)) expect(LINE.test(line)).toBe(true);
    }
  });

  it('refuses a project folder that is a link (test 7)', () => {
    const root = scratch();
    const project = join(root, 'real', 'project');
    continuedProject(project);
    linkFolder(project, join(root, 'link'));
    linkFolder(join(root, 'real'), join(root, 'parent'));
    for (const path of [join(root, 'link'), join(root, 'parent', 'project')]) {
      const result = run([path]);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(
        'continue-check: the project folder is a link or is reached through one\n',
      );
      expect(result.status).toBe(2);
      expectClean(result.stderr, [root]);
    }
  });

  it("refuses '..' (test 8)", () => {
    const root = scratch();
    const project = join(root, 'project');
    continuedProject(project);
    mkdirSync(join(root, 'a'));
    for (const args of [
      [`${root}/a/../project`],
      [`${root}\\a\\..\\project`],
      [project, '--transcripts', `${root}/../x`],
    ]) {
      const result = run(args);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe("continue-check: give each folder without a '..' part\n");
      expect(result.status).toBe(2);
    }
  });

  it('refuses a folder that is not a continued project (test 9)', () => {
    const root = scratch();
    const projects: string[] = [notContinued(root, 'none')];
    const asFile = notContinued(root, 'history-file');
    write(join(asFile, 'history'), 'CANARY\n');
    projects.push(asFile);
    const big = notContinued(root, 'big');
    write(join(big, CONTINUE_SOURCE_FILE), `{"title":"CANARY${' '.repeat(17 * 1024)}"}`);
    projects.push(big);
    const invalid = notContinued(root, 'invalid');
    write(join(invalid, CONTINUE_SOURCE_FILE), '{"CANARY":');
    projects.push(invalid);
    for (const [name, value] of [
      ['incomplete', { complete: false }],
      ['fraction', { parts: 1.5 }],
    ] as const) {
      const project = notContinued(root, name);
      write(
        join(project, CONTINUE_SOURCE_FILE),
        JSON.stringify({ ...source({ title: 'CANARY' }), ...value }),
      );
      projects.push(project);
    }
    const negative = notContinued(root, 'negative');
    const record = source({ title: 'CANARY' });
    write(
      join(negative, CONTINUE_SOURCE_FILE),
      JSON.stringify({ ...record, artifacts: { ...record.artifacts, held: -1 } }),
    );
    projects.push(negative);
    const linked = notContinued(root, 'linked');
    continuedProject(join(root, 'elsewhere'));
    linkFolder(join(root, 'elsewhere', 'history'), join(linked, 'history'));
    projects.push(linked);
    for (const project of projects) {
      const result = run([project]);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('continue-check: this folder is not a continued project\n');
      expect(result.status).toBe(2);
      expectClean(result.stderr, [root]);
    }
  });

  it('does not read a 50 MB HANDOFF (test 10)', () => {
    const root = scratch();
    const project = join(root, 'project');
    continuedProject(project, { handoff: '# CANARY\n## Goal\n' });
    truncateSync(join(project, CONTINUE_HANDOFF_FILE), 50 * 1024 * 1024);
    const result = run([project]);
    expect(result.status).toBe(0);
    expectClean(result.stdout + result.stderr, [root]);
    expect(result.stdout).toContain('handoff exists: true\n');
    expect(result.stdout).toContain('handoff over the size bound: true\n');
    expect(result.stdout).toContain('handoff read: false\n');
    for (const name of [
      'goal',
      'where things stand',
      'decisions and why',
      'data and figures given in the chat',
      'what is running and where',
      'open threads',
      'next steps',
    ])
      expect(result.stdout).toContain(`handoff ${name}: false\n`);
  });

  it('an INDEX with no rows (test 11)', () => {
    const root = scratch();
    const project = join(root, 'project');
    continuedProject(project, { index: CHAT_ARTIFACT_INDEX });
    const result = run([project]);
    expect(result.status).toBe(0);
    expect(result.stdout).toContain('index read: true\n');
    expect(result.stdout).toContain('index header present: true\n');
    expect(result.stdout).toContain('index rows: 0\n');
    expectClean(result.stdout, [root]);
  });

  it('a transcript line that is not JSON (test 12)', () => {
    const root = scratch();
    const project = join(root, 'project');
    continuedProject(project);
    const store = join(root, 'store');
    write(join(store, 'one.jsonl'), `CANARY {\n{"type":\nCANARY${'x'.repeat(9 * 1024 * 1024)}\n`);
    const result = run([project, '--transcripts', store]);
    expect(result.status).toBe(0);
    expectClean(result.stdout + result.stderr, [root]);
    expect(result.stdout).toContain('transcript lines: 3\n');
    expect(result.stdout).toContain('transcript lines not json: 2\n');
    expect(result.stdout).toContain('transcript lines too long: 1\n');
  });

  it('a file it cannot read (test 13)', () => {
    const root = scratch();
    const project = join(root, 'project');
    continuedProject(project);
    mkdirSync(join(project, CONTINUE_HANDOFF_FILE));
    mkdirSync(join(project, CONTINUE_PROGRESS_FILE));
    write(join(root, 'outside', 'INDEX.md'), `${CHAT_ARTIFACT_INDEX}| CANARY | a |  |  |\n`);
    mkdirSync(join(project, 'artifacts'), { recursive: true });
    // Windows refuses a file link without the privilege: then only the link part is skipped.
    const linked = linkFile(join(root, 'outside', 'INDEX.md'), join(project, CONTINUE_INDEX_FILE));
    const result = run([project]);
    expect(result.status).toBe(0);
    expectClean(result.stdout + result.stderr, [root]);
    expect(result.stdout).toContain('handoff exists: false\n');
    expect(result.stdout).toContain('handoff read: false\n');
    expect(result.stdout).toContain('progress read: false\n');
    expect(result.stdout).toContain('index read: false\n');
    expect(result.stdout).toContain(`artifacts links: ${linked ? 1 : 0}\n`);
  });

  it.skipIf(WIN || ROOT_USER)(
    'a HANDOFF without read permission (test 13, POSIX only: Windows has no mode bits and root reads everything)',
    () => {
      const root = scratch();
      const project = join(root, 'project');
      continuedProject(project, { handoff: '# CANARY\n## Goal\n' });
      chmodSync(join(project, CONTINUE_HANDOFF_FILE), 0o000);
      const result = run([project]);
      chmodSync(join(project, CONTINUE_HANDOFF_FILE), 0o600);
      expect(result.status).toBe(0);
      expectClean(result.stdout + result.stderr, [root]);
      expect(result.stdout).toContain('handoff exists: true\n');
      expect(result.stdout).toContain('handoff read: false\n');
      expect(result.stdout).toContain('handoff goal: false\n');
    },
  );

  it('usage lines (test 14)', () => {
    const root = scratch();
    const project = join(root, 'project');
    continuedProject(project);
    const usage =
      'continue-check: usage: continue-check.mjs <project folder> [--transcripts <folder>]...\n';
    const file = join(root, 'file.jsonl');
    write(file, 'CANARY\n');
    const cases: [string[], string, number][] = [
      [[], usage, 2],
      [['--bogus'], usage, 2],
      [[project, '--bogus'], usage, 2],
      [[project, project], usage, 2],
      [[project, '--transcripts'], usage, 2],
      [
        [project, ...Array.from({ length: 5 }, () => ['--transcripts', root]).flat()],
        'continue-check: at most 4 transcript folders\n',
        2,
      ],
      [[join(root, 'missing')], 'continue-check: the project folder was not found\n', 2],
      [[file], 'continue-check: the project folder is not a folder\n', 2],
      [
        [project, '--transcripts', join(root, 'missing')],
        'continue-check: a transcript folder was not found\n',
        2,
      ],
      [
        [project, '--transcripts', file],
        'continue-check: a transcript folder is not a folder\n',
        2,
      ],
    ];
    for (const [args, line, code] of cases) {
      const result = run(args);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe(line);
      expect(result.status).toBe(code);
    }
  });

  it.skipIf(WIN || ROOT_USER)(
    'a transcript folder it cannot list (test 14, POSIX only: Windows has no mode bits and root reads everything)',
    () => {
      const root = scratch();
      const project = join(root, 'project');
      continuedProject(project);
      const store = join(root, 'store');
      mkdirSync(store);
      chmodSync(store, 0o000);
      const result = run([project, '--transcripts', store]);
      chmodSync(store, 0o700);
      expect(result.stdout).toBe('');
      expect(result.stderr).toBe('continue-check: a transcript folder could not be read\n');
      expect(result.status).toBe(1);
    },
  );

  it('never follows a link in a transcript folder and reads a hard-linked file once (test 15)', () => {
    const root = scratch();
    const project = join(root, 'project');
    continuedProject(project);
    const store = join(root, 'store');
    transcript(join(store, 'a.jsonl'), [{ path: join(project, continuePartPath(1)) }]);
    linkSync(join(store, 'a.jsonl'), join(store, 'b.jsonl'));
    transcript(
      join(root, 'outside', 'c.jsonl'),
      [{ path: join(project, continuePartPath(2)) }],
      [],
      'CANARY',
    );
    // Windows refuses a file link without the privilege: then only this link is skipped.
    const linked = linkFile(join(root, 'outside', 'c.jsonl'), join(store, 'c.jsonl'));
    const result = run([project, '--transcripts', store]);
    expect(result.status).toBe(0);
    expectClean(result.stdout + result.stderr, [root]);
    expect(result.stdout).toContain('transcript files: 1\n');
    expect(result.stdout).toContain(`transcript links skipped: ${linked ? 1 : 0}\n`);
    expect(result.stdout).toContain('part-0001.md reads: 1\n');
    expect(result.stdout).toContain('part-0002.md reads: 0\n');
  });

  it('imports only node: modules (test 16)', () => {
    const text = readFileSync(SCRIPT, 'utf8');
    const specifiers = [
      ...text.matchAll(/\bimport\s[^'"]*?from\s*['"]([^'"]+)['"]/g),
      ...text.matchAll(/\bimport\s*['"]([^'"]+)['"]/g),
      ...text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g),
    ].map((match) => match[1]!);
    expect(specifiers.length).toBeGreaterThan(0);
    for (const specifier of specifiers) expect(specifier.startsWith('node:')).toBe(true);
  });
});
