#!/usr/bin/env node
// Checks the structure of one continued project, for step 9 of the manual acceptance
// script in docs/roadmap/memory-and-history.md section 11 (memory and history M20).
//
//   node packages/daemon/scripts/continue-check.mjs <project folder> [--transcripts <folder>]...
//
// The project folder is one Puddle built with Continue: it holds `history/source.json`.
// Each `--transcripts` folder (at most four) holds Claude Code transcripts (`<ref>.jsonl`
// and `<ref>/subagents/agent-*.jsonl`), and the check counts the Read calls they make on
// the project's record files.
//
// What is printed: `continue-check 1`, then fixed lines of the form `<label>: <value>`,
// where every label is a string literal below (or `part-NNNN.md reads`, a name Puddle
// chose) and every value is true, false or a count.
//
// What is never printed: a line of any file it reads, a file name the owner chose, a path,
// text from a transcript, the reason text of an artifact Claude could not read, or an
// error message. A refusal is one fixed line on stderr.
//
// It looks at everything inside the project with lstat and never follows a link. It opens
// only `history/source.json`, `HANDOFF.md`, `history/progress.md`, `artifacts/INDEX.md`,
// the `history/artifacts*.md` files and the transcript files, each only after lstat says
// it is a regular file, and checks the open handle is that same file. It writes nothing.
import { Buffer } from 'node:buffer';
import { constants, realpathSync } from 'node:fs';
import { lstat, open, opendir, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

/** Every bound the check keeps. */
export const LIMITS = Object.freeze({
  transcriptFolders: 4,
  sourceBytes: 16 * 1024,
  handoffBytes: 4 * 1024 * 1024,
  progressBytes: 1024 * 1024,
  chunkBytes: 64 * 1024,
  tableLineBytes: 1024 * 1024,
  tableFileBytes: 256 * 1024 * 1024,
  artifactsFiles: 1000,
  listingEntries: 100_000,
  treeDepth: 8,
  transcriptFiles: 1000,
  transcriptBytes: 8 * 1024 * 1024 * 1024,
  transcriptLineBytes: 8 * 1024 * 1024,
  projectKeyChars: 200,
  partReadLines: 9999,
});

/** Every project-relative name the check uses, as `layout.ts` and `source.ts` name them. */
export const NAMES = Object.freeze({
  history: 'history',
  parts: 'history/parts',
  transcript: 'history/transcript.md',
  outline: 'history/OUTLINE.md',
  artifactsFile: 'history/artifacts.md',
  progress: 'history/progress.md',
  guide: 'history/CONTINUE.md',
  source: 'history/source.json',
  artifacts: 'artifacts',
  index: 'artifacts/INDEX.md',
  indexName: 'INDEX.md',
  handoff: 'HANDOFF.md',
  docs: 'docs',
  progressMark: '<!-- puddle:progress -->',
  indexHeader: '| Title | Local file | Link | Publishing account |',
});

/** The seven HANDOFF headings of the continue guide, in its order, lower case. */
export const HANDOFF_HEADINGS = Object.freeze([
  'goal',
  'where things stand',
  'decisions and why',
  'data and figures given in the chat',
  'what is running and where',
  'open threads',
  'next steps',
]);

const PROGRESS_SECTIONS = new Map([
  ['Read the record', 'record'],
  ['Artifacts and links', 'artifacts'],
  ['Hand-off', 'handoff'],
]);

const WIN = process.platform === 'win32';

/** Part `n`, as `continuePartPath`: four digits, more past 9,999. */
export function partPath(n) {
  if (!Number.isSafeInteger(n) || n < 1) throw new RangeError('file number out of range');
  return `${NAMES.parts}/part-${String(n).padStart(4, '0')}.md`;
}

// ---------------------------------------------------------------------------------------
// Refusals: one fixed line each.
// ---------------------------------------------------------------------------------------

const REFUSALS = {
  usage: ['usage: continue-check.mjs <project folder> [--transcripts <folder>]...', 2],
  tooMany: [`at most ${LIMITS.transcriptFolders} transcript folders`, 2],
  dotdot: ["give each folder without a '..' part", 2],
  projectMissing: ['the project folder was not found', 2],
  projectNotFolder: ['the project folder is not a folder', 2],
  projectLink: ['the project folder is a link or is reached through one', 2],
  notContinued: ['this folder is not a continued project', 2],
  projectUnreadable: ['the project folder could not be read', 1],
  transcriptsMissing: ['a transcript folder was not found', 2],
  transcriptsNotFolder: ['a transcript folder is not a folder', 2],
  transcriptsUnreadable: ['a transcript folder could not be read', 1],
  unexpected: ['stopped by an unexpected error', 1],
};

class Refusal extends Error {
  constructor(kind) {
    super(kind);
    this.kind = kind;
  }
}

function refuse(kind) {
  throw new Refusal(kind);
}

function codeOf(error) {
  return error && typeof error === 'object' && 'code' in error ? error.code : undefined;
}

/**
 * The command line. Returns `{ project, transcripts }` or `{ refusal }`, checked in the
 * order usage, too many, `..`.
 */
export function parseArgs(args) {
  let project;
  const transcripts = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === '--transcripts') {
      const value = args[i + 1];
      if (value === undefined || value === '') return { refusal: 'usage' };
      transcripts.push(value);
      i++;
    } else if (arg.startsWith('-') || arg === '' || project !== undefined) {
      return { refusal: 'usage' };
    } else {
      project = arg;
    }
  }
  if (project === undefined) return { refusal: 'usage' };
  if (transcripts.length > LIMITS.transcriptFolders) return { refusal: 'tooMany' };
  for (const value of [project, ...transcripts]) {
    if (value.split(/[\\/]/).includes('..')) return { refusal: 'dotdot' };
  }
  return { project, transcripts };
}

// ---------------------------------------------------------------------------------------
// Reading without following links.
// ---------------------------------------------------------------------------------------

async function lstatOrNull(path) {
  try {
    return await lstat(path, { bigint: true });
  } catch {
    return null;
  }
}

async function isRealFolder(path) {
  const stats = await lstatOrNull(path);
  return stats !== null && stats.isDirectory() && !stats.isSymbolicLink();
}

async function isRegularFile(path) {
  const stats = await lstatOrNull(path);
  return stats !== null && stats.isFile();
}

const OPEN_FLAGS = constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0);

/**
 * Opens `path` only when lstat says it is a regular file and the open handle is that same
 * file. Returns `{ handle, size, id }` or null. The caller closes the handle.
 */
async function openRegular(path) {
  const before = await lstatOrNull(path);
  if (before === null || !before.isFile()) return null;
  let handle;
  try {
    handle = await open(path, OPEN_FLAGS);
  } catch {
    return null;
  }
  try {
    const after = await handle.stat({ bigint: true });
    if (!after.isFile() || after.dev !== before.dev || after.ino !== before.ino) {
      await handle.close().catch(() => {});
      return null;
    }
    return { handle, size: after.size, id: `${after.dev}:${after.ino}` };
  } catch {
    await handle.close().catch(() => {});
    return null;
  }
}

/** Reads a whole small file, or null when it is not a regular file or cannot be read. */
async function readSmall(path, bound) {
  const opened = await openRegular(path);
  if (opened === null) return { state: 'unreadable' };
  const { handle, size } = opened;
  try {
    if (size > BigInt(bound)) return { state: 'too-large' };
    const buffer = Buffer.alloc(bound + 1);
    let length = 0;
    while (length < buffer.length) {
      const { bytesRead } = await handle.read(buffer, length, buffer.length - length, length);
      if (bytesRead === 0) break;
      length += bytesRead;
    }
    if (length > bound) return { state: 'too-large' };
    return { state: 'read', text: buffer.subarray(0, length).toString('utf8') };
  } catch {
    return { state: 'unreadable' };
  } finally {
    await handle.close().catch(() => {});
  }
}

const TOO_LONG = Symbol('too long');

/**
 * The lines of an open file, streamed in 64 KiB chunks, a trailing `\r` removed. A line
 * over `lineBytes` yields `TOO_LONG` instead. Reading stops after `maxBytes`, and
 * `budget.bytes` (when given) is charged and stops reading at zero.
 */
async function* lines(handle, { lineBytes, maxBytes, budget }) {
  const buffer = Buffer.alloc(LIMITS.chunkBytes);
  let pieces = [];
  let pending = 0;
  let tooLong = false;
  let position = 0;
  const finish = () => {
    const result = tooLong
      ? TOO_LONG
      : Buffer.concat(pieces, pending).toString('utf8').replace(/\r$/, '');
    pieces = [];
    pending = 0;
    tooLong = false;
    return result;
  };
  for (;;) {
    let want = Math.min(buffer.length, maxBytes - position);
    if (budget) want = Math.min(want, budget.bytes);
    if (want <= 0) {
      if (budget && budget.bytes <= 0) budget.cut = true;
      break;
    }
    const { bytesRead } = await handle.read(buffer, 0, want, position);
    if (bytesRead === 0) break;
    position += bytesRead;
    if (budget) budget.bytes -= bytesRead;
    let start = 0;
    for (;;) {
      const newline = buffer.indexOf(0x0a, start);
      const end = newline === -1 || newline >= bytesRead ? bytesRead : newline;
      if (!tooLong) {
        if (pending + (end - start) > lineBytes) {
          tooLong = true;
          pieces = [];
          pending = 0;
        } else if (end > start) {
          pieces.push(Buffer.from(buffer.subarray(start, end)));
          pending += end - start;
        }
      }
      if (end === bytesRead) break;
      yield finish();
      start = end + 1;
    }
  }
  if (pending > 0 || tooLong) yield finish();
}

/** Lists one folder once, without recursion. Yields names, and reports a cut. */
async function listOnce(path, state) {
  const names = [];
  const dir = await opendir(path);
  for await (const entry of dir) {
    if (names.length >= LIMITS.listingEntries) {
      state.cut = true;
      break;
    }
    names.push(entry.name);
  }
  return names;
}

// ---------------------------------------------------------------------------------------
// The project.
// ---------------------------------------------------------------------------------------

function sameSpelling(a, b) {
  if (!WIN) return a === b;
  const fold = (path) => path.replace(/\\/g, '/').toLowerCase();
  return fold(a) === fold(b);
}

/** Resolves the project folder and refuses anything that is not a plain folder. */
async function projectRoot(given) {
  const path = resolve(given);
  let followed;
  try {
    followed = await stat(path);
  } catch (error) {
    const code = codeOf(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') refuse('projectMissing');
    refuse('projectUnreadable');
  }
  if (!followed.isDirectory()) refuse('projectNotFolder');
  let real;
  try {
    const own = await lstat(path);
    if (own.isSymbolicLink()) refuse('projectLink');
    real = realpathSync.native(path);
  } catch (error) {
    if (error instanceof Refusal) throw error;
    refuse('projectUnreadable');
  }
  if (!sameSpelling(real, path)) refuse('projectLink');
  return real;
}

const SOURCE_COUNTS = [
  ['parts'],
  ['messages'],
  ['outline_files'],
  ['artifacts', 'to_pull', 'app_artifact'],
  ['artifacts', 'to_pull', 'claude_code_artifact'],
  ['artifacts', 'to_pull', 'other'],
  ['artifacts', 'recovered'],
  ['artifacts', 'held'],
  ['artifacts', 'too_large'],
  ['artifacts', 'missing'],
];

function pick(value, keys) {
  let current = value;
  for (const key of keys) {
    if (current === null || typeof current !== 'object' || Array.isArray(current)) return undefined;
    current = current[key];
  }
  return current;
}

/** Reads `history/source.json`, refusing a folder that is not a continued project. */
async function readSource(project) {
  let history;
  try {
    history = await lstat(join(project, NAMES.history));
  } catch (error) {
    const code = codeOf(error);
    if (code === 'ENOENT' || code === 'ENOTDIR') refuse('notContinued');
    refuse('projectUnreadable');
  }
  if (history.isSymbolicLink() || !history.isDirectory()) refuse('notContinued');
  const read = await readSmall(join(project, NAMES.source), LIMITS.sourceBytes);
  if (read.state !== 'read') refuse('notContinued');
  let value;
  try {
    value = JSON.parse(read.text);
  } catch {
    refuse('notContinued');
  }
  if (pick(value, ['version']) !== 1 || pick(value, ['complete']) !== true) refuse('notContinued');
  const counts = {};
  for (const keys of SOURCE_COUNTS) {
    const n = pick(value, keys);
    if (!Number.isSafeInteger(n) || n < 0) refuse('notContinued');
    counts[keys.join('.')] = n;
  }
  return counts;
}

const PART_NAME = /^part-([0-9]{4,})\.md$/;
const OUTLINE_NAME = /^OUTLINE(-[1-9][0-9]*)?\.md$/;
const ARTIFACTS_NAME = /^artifacts-([1-9][0-9]*)\.md$/;

async function scanHistory(project, report) {
  const state = { cut: false };
  const history = join(project, NAMES.history);
  const artifactsFiles = [];
  let names = [];
  try {
    names = await listOnce(history, state);
  } catch {
    refuse('projectUnreadable');
  }
  for (const name of names) {
    if (OUTLINE_NAME.test(name)) {
      if (await isRegularFile(join(history, name))) report.outlineFiles++;
      continue;
    }
    const match = ARTIFACTS_NAME.exec(name);
    if (match && Number(match[1]) >= 2 && Number.isSafeInteger(Number(match[1]))) {
      if (artifactsFiles.length < LIMITS.artifactsFiles) artifactsFiles.push(name);
    }
  }
  const parts = join(project, NAMES.parts);
  if (await isRealFolder(parts)) {
    let partNames;
    try {
      partNames = await listOnce(parts, state);
    } catch {
      partNames = [];
    }
    for (const name of partNames) {
      const match = PART_NAME.exec(name);
      if (!match) continue;
      const n = Number(match[1]);
      if (!Number.isSafeInteger(n) || n < 1 || partPath(n) !== `${NAMES.parts}/${name}`) continue;
      if (await isRegularFile(join(parts, name))) report.partFiles++;
    }
  }
  report.historyCut = state.cut;
  report.transcriptPresent = await isRegularFile(join(project, NAMES.transcript));
  report.guidePresent = await isRegularFile(join(project, NAMES.guide));
  return artifactsFiles;
}

const NOT_READABLE = '(not readable:';
const ENDED = "(ended at the user's request";

function countProgress(text, report) {
  report.progressRead = true;
  let section = 'outside';
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    if (line.trim() === NAMES.progressMark) report.progressMark = true;
    if (line.startsWith('## ')) {
      section = PROGRESS_SECTIONS.get(line.slice(3).trim()) ?? 'outside';
      continue;
    }
    let ticked;
    if (line.startsWith('- [ ] ')) ticked = false;
    else if (line.startsWith('- [x] ') || line.startsWith('- [X] ')) ticked = true;
    else continue;
    const counts = report.progress;
    counts[ticked ? 'ticked' : 'unticked']++;
    if (section === 'outside') counts.outside++;
    else counts[`${section}${ticked ? 'Ticked' : 'Unticked'}`]++;
    const mark = line.indexOf(NOT_READABLE);
    if (mark !== -1) {
      counts.notReadable++;
      const after = line.slice(mark + NOT_READABLE.length).toLowerCase();
      if (after.includes('not found')) counts.notFound++;
      else if (after.includes('declin')) counts.declined++;
      else counts.otherReason++;
    }
    if (line.includes(ENDED)) counts.ended++;
  }
}

const FENCE = /^ {0,3}(`{3,}|~{3,})/;
const ATX = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/;

function countHandoff(text, report) {
  report.handoffRead = true;
  let fence = null;
  for (const raw of text.split('\n')) {
    const line = raw.replace(/\r$/, '');
    const opening = FENCE.exec(line);
    if (fence !== null) {
      if (opening && opening[1][0] === fence[0] && opening[1].length >= fence.length) fence = null;
      continue;
    }
    if (opening) {
      fence = opening[1];
      continue;
    }
    const heading = ATX.exec(line);
    if (!heading) continue;
    const name = (heading[2] ?? '')
      .replace(/[ \t]+#+$/, '')
      .trim()
      .replace(/:$/, '')
      .trim()
      .toLowerCase();
    const index = HANDOFF_HEADINGS.indexOf(name);
    if (index === -1) report.handoffOther++;
    else report.handoffHeadings[index] = true;
  }
}

const SEPARATOR = /^\|(\s*:?-+:?\s*\|)+\s*$/;

async function countIndex(project, report) {
  const opened = await openRegular(join(project, NAMES.index));
  if (opened === null) return;
  const { handle } = opened;
  try {
    let header = false;
    let rows = 0;
    let local = 0;
    let tooLong = 0;
    for await (const line of lines(handle, {
      lineBytes: LIMITS.tableLineBytes,
      maxBytes: LIMITS.tableFileBytes,
    })) {
      if (line === TOO_LONG) {
        tooLong++;
        continue;
      }
      if (!header) {
        if (line === NAMES.indexHeader) header = true;
        continue;
      }
      if (!line.startsWith('| ') || SEPARATOR.test(line)) continue;
      rows++;
      const cells = line.split(/(?<!\\)\|/);
      if ((cells[2] ?? '').trim() !== '') local++;
    }
    report.indexRead = true;
    report.indexHeader = header;
    report.indexRows = rows;
    report.indexLocal = local;
    report.indexTooLong = tooLong;
  } catch {
    report.indexRead = false;
  } finally {
    await handle.close().catch(() => {});
  }
}

const ARTIFACT_ROW = /^\| [1-9][0-9]* \|/;

async function countArtifactRows(project, extraFiles, report) {
  const files = [NAMES.artifactsFile, ...extraFiles.map((name) => `${NAMES.history}/${name}`)];
  for (const file of files) {
    const opened = await openRegular(join(project, file));
    if (opened === null) continue;
    const { handle } = opened;
    try {
      for await (const line of lines(handle, {
        lineBytes: LIMITS.tableLineBytes,
        maxBytes: LIMITS.tableFileBytes,
      })) {
        if (line !== TOO_LONG && ARTIFACT_ROW.test(line)) report.artifactRows++;
      }
    } catch {
      // A file that cannot be read adds no rows.
    } finally {
      await handle.close().catch(() => {});
    }
  }
}

const PULLED_NAME = /^pulled-[1-9][0-9]*\.[A-Za-z0-9]+$/;

/** Walks `docs/` or `artifacts/` with lstat, never entering a link. */
async function walkTree(root, visit) {
  const state = { entries: 0, cut: false };
  const step = async (folder, depth) => {
    let dir;
    try {
      dir = await opendir(folder);
    } catch {
      return;
    }
    const folders = [];
    for await (const entry of dir) {
      if (state.entries >= LIMITS.listingEntries) {
        state.cut = true;
        break;
      }
      state.entries++;
      const path = join(folder, entry.name);
      const stats = await lstatOrNull(path);
      if (stats === null) continue;
      if (stats.isSymbolicLink()) visit('link', entry.name, depth);
      else if (stats.isDirectory()) folders.push(path);
      else if (stats.isFile()) visit('file', entry.name, depth);
    }
    for (const child of folders) {
      if (state.cut) return;
      if (depth + 1 >= LIMITS.treeDepth) {
        state.cut = true;
        return;
      }
      await step(child, depth + 1);
    }
  };
  await step(root, 0);
  return state.cut;
}

async function countArtifactsFolder(project, report) {
  const root = join(project, NAMES.artifacts);
  if (!(await isRealFolder(root))) return;
  report.artifactsCut = await walkTree(root, (kind, name, depth) => {
    if (kind === 'link') {
      report.artifactsLinks++;
      return;
    }
    if (depth === 0 && name === NAMES.indexName) return;
    report.artifactsFiles++;
    if (depth === 0 && PULLED_NAME.test(name)) report.artifactsPulled++;
  });
}

async function countDocs(project, report) {
  const root = join(project, NAMES.docs);
  if (!(await isRealFolder(root))) return;
  report.docsPresent = true;
  report.docsCut = await walkTree(root, (kind, name) => {
    if (kind === 'link') {
      report.docsLinks++;
      return;
    }
    report.docsFiles++;
    const lower = name.toLowerCase();
    if (lower.endsWith('.md')) report.docsMarkdown++;
    else if (lower.endsWith('.csv')) report.docsCsv++;
  });
}

// ---------------------------------------------------------------------------------------
// Transcripts.
// ---------------------------------------------------------------------------------------

function normalise(path) {
  let result = path.replace(/\\/g, '/');
  result = result.replace(/^\/([A-Za-z])\//, '$1:/');
  return WIN ? result.toLowerCase() : result;
}

function sameName(rest, name) {
  return rest === (WIN ? name.toLowerCase() : name);
}

const REST_PART = /^history\/parts\/part-([0-9]{4,})\.md$/i;
const REST_OUTLINE = /^history\/OUTLINE(-[1-9][0-9]*)?\.md$/;
/** On Windows the rest is lower case, so the outline name is compared in lower case. */
const REST_OUTLINE_LOWER = /^history\/outline(-[1-9][0-9]*)?\.md$/;
const PLACED_ELSEWHERE = /(^|\/)parts\/part-[0-9]{4,}\.md$/i;

/** Counts one Read call's path against the project. The path is not kept. */
function countRead(input, projectNorm, report) {
  const raw = typeof input.file_path === 'string' ? input.file_path : input.path;
  if (typeof raw !== 'string') return;
  const path = normalise(raw);
  const prefix = `${projectNorm}/`;
  if (!path.startsWith(prefix)) {
    if (PLACED_ELSEWHERE.test(path)) report.unplaced++;
    return;
  }
  const rest = path.slice(prefix.length);
  const part = REST_PART.exec(rest);
  if (part) {
    const n = Number(part[1]);
    if (Number.isSafeInteger(n) && n >= 1 && sameName(rest, partPath(n))) {
      report.partCalls++;
      if (typeof input.offset === 'number' || typeof input.limit === 'number')
        report.partCallsWindowed++;
      report.partReads.set(n, (report.partReads.get(n) ?? 0) + 1);
    }
    return;
  }
  if ((WIN ? REST_OUTLINE_LOWER : REST_OUTLINE).test(rest)) {
    report.outlineReads++;
    return;
  }
  if (sameName(rest, NAMES.transcript)) report.transcriptReads++;
}

/** Counts the Read calls of one transcript line. False when the line is not JSON. */
function countLine(line, projectNorm, report) {
  let value;
  try {
    value = JSON.parse(line);
  } catch {
    return false;
  }
  const content = pick(value, ['message', 'content']);
  if (!Array.isArray(content)) return true;
  for (const block of content) {
    if (block === null || typeof block !== 'object') continue;
    if (block.type !== 'tool_use' || block.name !== 'Read') continue;
    if (block.input === null || typeof block.input !== 'object') continue;
    countRead(block.input, projectNorm, report);
  }
  return true;
}

async function readTranscript(path, projectNorm, seen, budget, report) {
  if (report.transcriptFiles + report.transcriptUnreadable >= LIMITS.transcriptFiles) {
    budget.cut = true;
    return;
  }
  if (budget.bytes <= 0) {
    budget.cut = true;
    return;
  }
  const opened = await openRegular(path);
  if (opened === null) {
    report.transcriptUnreadable++;
    return;
  }
  const { handle, id } = opened;
  try {
    if (seen.has(id)) return;
    seen.add(id);
    let lineCount = 0;
    let notJson = 0;
    let tooLong = 0;
    for await (const line of lines(handle, {
      lineBytes: LIMITS.transcriptLineBytes,
      maxBytes: Number.MAX_SAFE_INTEGER,
      budget,
    })) {
      if (line === TOO_LONG) {
        lineCount++;
        tooLong++;
        continue;
      }
      if (line.trim() === '') continue;
      lineCount++;
      if (!countLine(line, projectNorm, report)) notJson++;
    }
    report.transcriptFiles++;
    report.transcriptLines += lineCount;
    report.transcriptLinesNotJson += notJson;
    report.transcriptLinesTooLong += tooLong;
  } catch {
    report.transcriptUnreadable++;
  } finally {
    await handle.close().catch(() => {});
  }
}

/** Resolves each transcript folder once and refuses one that is missing or not a folder. */
async function transcriptRoots(given) {
  const roots = [];
  for (const value of given) {
    const path = resolve(value);
    let followed;
    try {
      followed = await stat(path);
    } catch (error) {
      const code = codeOf(error);
      if (code === 'ENOENT' || code === 'ENOTDIR') refuse('transcriptsMissing');
      refuse('transcriptsUnreadable');
    }
    if (!followed.isDirectory()) refuse('transcriptsNotFolder');
    try {
      roots.push(realpathSync.native(path));
    } catch {
      refuse('transcriptsUnreadable');
    }
  }
  return roots;
}

async function scanTranscripts(roots, project, report) {
  const projectNorm = normalise(project);
  const key = project.replace(/[^a-zA-Z0-9]/g, '-');
  const seen = new Set();
  const budget = { bytes: LIMITS.transcriptBytes, cut: false };
  for (const root of roots) {
    if (key.length <= LIMITS.projectKeyChars && basename(root) === key) report.namedFolders++;
    let names;
    try {
      names = await listOnce(root, { cut: false });
    } catch {
      refuse('transcriptsUnreadable');
    }
    for (const name of names) {
      const path = join(root, name);
      const stats = await lstatOrNull(path);
      if (stats === null) continue;
      if (stats.isSymbolicLink()) {
        report.transcriptLinks++;
        continue;
      }
      if (stats.isFile() && name.endsWith('.jsonl')) {
        await readTranscript(path, projectNorm, seen, budget, report);
        continue;
      }
      if (!stats.isDirectory()) continue;
      const subagents = join(path, 'subagents');
      const sub = await lstatOrNull(subagents);
      if (sub === null) continue;
      if (sub.isSymbolicLink()) {
        report.transcriptLinks++;
        continue;
      }
      if (!sub.isDirectory()) continue;
      let agentNames;
      try {
        agentNames = await listOnce(subagents, { cut: false });
      } catch {
        continue;
      }
      for (const agent of agentNames) {
        const agentPath = join(subagents, agent);
        const agentStats = await lstatOrNull(agentPath);
        if (agentStats === null) continue;
        if (agentStats.isSymbolicLink()) {
          report.transcriptLinks++;
          continue;
        }
        if (agentStats.isFile() && agent.startsWith('agent-') && agent.endsWith('.jsonl'))
          await readTranscript(agentPath, projectNorm, seen, budget, report);
      }
    }
  }
  report.transcriptsCut = budget.cut;
}

// ---------------------------------------------------------------------------------------
// The check and its report.
// ---------------------------------------------------------------------------------------

function emptyReport() {
  return {
    source: {},
    partFiles: 0,
    outlineFiles: 0,
    historyCut: false,
    transcriptPresent: false,
    guidePresent: false,
    progressRead: false,
    progressMark: false,
    progress: {
      ticked: 0,
      unticked: 0,
      recordTicked: 0,
      recordUnticked: 0,
      artifactsTicked: 0,
      artifactsUnticked: 0,
      handoffTicked: 0,
      handoffUnticked: 0,
      outside: 0,
      notReadable: 0,
      notFound: 0,
      declined: 0,
      otherReason: 0,
      ended: 0,
    },
    handoffExists: false,
    handoffOverBound: false,
    handoffRead: false,
    handoffHeadings: HANDOFF_HEADINGS.map(() => false),
    handoffOther: 0,
    indexRead: false,
    indexHeader: false,
    indexRows: 0,
    indexLocal: 0,
    indexTooLong: 0,
    artifactRows: 0,
    artifactsFiles: 0,
    artifactsPulled: 0,
    artifactsLinks: 0,
    artifactsCut: false,
    docsPresent: false,
    docsFiles: 0,
    docsMarkdown: 0,
    docsCsv: 0,
    docsLinks: 0,
    docsCut: false,
    transcriptsGiven: 0,
    namedFolders: 0,
    transcriptFiles: 0,
    transcriptUnreadable: 0,
    transcriptLinks: 0,
    transcriptLines: 0,
    transcriptLinesNotJson: 0,
    transcriptLinesTooLong: 0,
    transcriptsCut: false,
    partCalls: 0,
    partCallsWindowed: 0,
    partReads: new Map(),
    outlineReads: 0,
    transcriptReads: 0,
    unplaced: 0,
  };
}

/**
 * Checks one continued project. `options` is `parseArgs`'s answer. Throws a refusal
 * (`error.kind`) for a folder it will not check.
 */
export async function checkProject(options) {
  const report = emptyReport();
  const project = await projectRoot(options.project);
  report.source = await readSource(project);
  const roots = await transcriptRoots(options.transcripts);
  report.transcriptsGiven = options.transcripts.length;

  const extraArtifacts = await scanHistory(project, report);

  const progress = await readSmall(join(project, NAMES.progress), LIMITS.progressBytes);
  if (progress.state === 'read') countProgress(progress.text, report);

  const handoffPath = join(project, NAMES.handoff);
  const handoffStats = await lstatOrNull(handoffPath);
  report.handoffExists = handoffStats !== null && handoffStats.isFile();
  if (report.handoffExists) {
    if (handoffStats.size > BigInt(LIMITS.handoffBytes)) {
      report.handoffOverBound = true;
    } else {
      const handoff = await readSmall(handoffPath, LIMITS.handoffBytes);
      if (handoff.state === 'read') countHandoff(handoff.text, report);
      else if (handoff.state === 'too-large') report.handoffOverBound = true;
    }
  }

  await countIndex(project, report);
  await countArtifactRows(project, extraArtifacts, report);
  await countArtifactsFolder(project, report);
  await countDocs(project, report);
  if (roots.length > 0) await scanTranscripts(roots, project, report);
  return report;
}

/** The report's text: `continue-check 1`, then one fixed line per count. */
export function formatReport(report) {
  const s = report.source;
  const p = report.progress;
  const reads = [...report.partReads.values()];
  const out = [
    'continue-check 1',
    ['source whole', true],
    ['source parts', s.parts],
    ['source messages', s.messages],
    ['source outline files', s.outline_files],
    ['source artifacts to pull app artifact', s['artifacts.to_pull.app_artifact']],
    ['source artifacts to pull claude code artifact', s['artifacts.to_pull.claude_code_artifact']],
    ['source artifacts to pull other', s['artifacts.to_pull.other']],
    ['source artifacts recovered', s['artifacts.recovered']],
    ['source artifacts held', s['artifacts.held']],
    ['source artifacts too large', s['artifacts.too_large']],
    ['source artifacts missing', s['artifacts.missing']],
    ['part files', report.partFiles],
    ['outline files', report.outlineFiles],
    ['history listing cut', report.historyCut],
    ['transcript file present', report.transcriptPresent],
    ['guide file present', report.guidePresent],
    ['progress read', report.progressRead],
    ['progress mark present', report.progressMark],
    ['progress items ticked', p.ticked],
    ['progress items unticked', p.unticked],
    ['progress record ticked', p.recordTicked],
    ['progress record unticked', p.recordUnticked],
    ['progress artifacts ticked', p.artifactsTicked],
    ['progress artifacts unticked', p.artifactsUnticked],
    ['progress hand-off ticked', p.handoffTicked],
    ['progress hand-off unticked', p.handoffUnticked],
    ['progress items outside the known sections', p.outside],
    ['progress not readable', p.notReadable],
    ['progress not readable not found', p.notFound],
    ['progress not readable declined', p.declined],
    ['progress not readable other', p.otherReason],
    ["progress ended at the user's request", p.ended],
    ['handoff exists', report.handoffExists],
    ['handoff over the size bound', report.handoffOverBound],
    ['handoff read', report.handoffRead],
    ...HANDOFF_HEADINGS.map((name, index) => [`handoff ${name}`, report.handoffHeadings[index]]),
    ['handoff other headings', report.handoffOther],
    ['index read', report.indexRead],
    ['index header present', report.indexHeader],
    ['index rows', report.indexRows],
    ['index rows with a local file', report.indexLocal],
    ['index rows without a local file', report.indexRows - report.indexLocal],
    ['index lines too long', report.indexTooLong],
    ['artifact rows', report.artifactRows],
    ['artifacts files', report.artifactsFiles],
    ['artifacts pulled files', report.artifactsPulled],
    ['artifacts links', report.artifactsLinks],
    ['artifacts listing cut', report.artifactsCut],
    ['docs present', report.docsPresent],
    ['docs files', report.docsFiles],
    ['docs markdown files', report.docsMarkdown],
    ['docs csv files', report.docsCsv],
    ['docs links', report.docsLinks],
    ['docs listing cut', report.docsCut],
    ['transcripts given', report.transcriptsGiven],
    ['transcript folders named after the project', report.namedFolders],
    ['transcript files', report.transcriptFiles],
    ['transcript files not readable', report.transcriptUnreadable],
    ['transcript links skipped', report.transcriptLinks],
    ['transcript lines', report.transcriptLines],
    ['transcript lines not json', report.transcriptLinesNotJson],
    ['transcript lines too long', report.transcriptLinesTooLong],
    ['transcripts cut', report.transcriptsCut],
    ['read calls on parts', report.partCalls],
    ['read calls on parts with offset or limit', report.partCallsWindowed],
    ['parts read at least once', reads.filter((n) => n >= 1).length],
    ['parts read more than once', reads.filter((n) => n > 1).length],
    ['outline reads', report.outlineReads],
    ['transcript file reads', report.transcriptReads],
    ['read calls the check could not place', report.unplaced],
  ];
  if (report.transcriptsGiven > 0 && s.parts <= LIMITS.partReadLines) {
    for (let n = 1; n <= s.parts; n++) {
      out.push([`part-${String(n).padStart(4, '0')}.md reads`, report.partReads.get(n) ?? 0]);
    }
  }
  return `${out
    .map((line) => {
      if (typeof line === 'string') return line;
      const [label, value] = line;
      if (typeof value === 'boolean') return `${label}: ${value}`;
      if (!Number.isSafeInteger(value) || value < 0) throw new Error('a count is out of range');
      return `${label}: ${value}`;
    })
    .join('\n')}\n`;
}

async function main(args) {
  const say = (kind) => {
    const [line, code] = REFUSALS[kind] ?? REFUSALS.unexpected;
    process.stderr.write(`continue-check: ${line}\n`);
    process.exitCode = code;
  };
  try {
    const parsed = parseArgs(args);
    if (parsed.refusal) return say(parsed.refusal);
    const report = await checkProject(parsed);
    const text = formatReport(report);
    process.stdout.write(text);
    process.exitCode = 0;
  } catch (error) {
    say(error instanceof Refusal ? error.kind : 'unexpected');
  }
}

function invokedPath() {
  try {
    return process.argv[1] ? realpathSync(process.argv[1]) : null;
  } catch {
    return null;
  }
}

const invoked = invokedPath();
if (invoked && pathToFileURL(invoked).href === import.meta.url) {
  main(process.argv.slice(2)).catch(() => {
    process.stderr.write('continue-check: stopped by an unexpected error\n');
    process.exitCode = 1;
  });
}
