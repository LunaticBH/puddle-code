/**
 * Fixtures for the continue builder's tests (memory and history M15a). Every
 * chat is synthetic, written by the archive's own import from an export ZIP
 * the test makes, and every build goes into a fresh temporary folder.
 */
import { mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { JsonValue } from '../../src/history/archive/model.js';
import {
  buildContinue,
  type ContinueBuildDeps,
  type ContinueBuildResult,
} from '../../src/history/continue/builder.js';
import { PROFILE, type ArchiveWorld } from './history-archive.js';
import {
  assistant,
  attachment,
  conversation,
  human,
  textBlock,
  thinkingBlock,
  timeAt,
  toolResultBlock,
  toolUseBlock,
  uuidFor,
} from './claude-export.js';

export const INDEX_HEADER =
  '# Artifacts\n\n| Title | Local file | Link | Publishing account |\n| --- | --- | --- | --- |\n';
export const GUIDE_SEED = { path: 'history/CONTINUE.md', text: 'The guide.\n' };
export const BUILT_AT = '2026-12-19T12:00:00.000Z';

/**
 * A fresh empty build folder, at its real path: the builder refuses a folder
 * reached through a link, and the temporary folder sits under one on macOS
 * (`/var` is `/private/var`).
 */
export function buildFolder(): { folder: string; dispose(): void } {
  const top = realpathSync.native(mkdtempSync(join(tmpdir(), 'puddle-continue-')));
  return { folder: top, dispose: () => rmSync(top, { recursive: true, force: true }) };
}

/** Builds chat `n` of `world` into `folder`. */
export function build(
  world: ArchiveWorld,
  n: number,
  folder: string,
  deps: Partial<ContinueBuildDeps> = {},
  input: { seedFiles?: { path: string; text: string }[]; header?: string } = {},
): Promise<ContinueBuildResult> {
  return buildContinue(
    {
      source: { profilesDir: world.profilesDir, profile: PROFILE, uuid: uuidFor(n) },
      folder,
      seedFiles: input.seedFiles ?? [GUIDE_SEED],
      artifactIndexHeader: input.header ?? INDEX_HEADER,
      now: BUILT_AT,
    },
    { cancelled: () => false, probe: async () => ({ level: 'ok' }), ...deps },
  );
}

/** A chat whose messages come from `make`. */
export function chatOf(n: number, messages: JsonValue[], name = `TITLE-MARKER ${n}`): JsonValue {
  return conversation({
    uuid: uuidFor(n),
    name,
    created_at: timeAt(n),
    updated_at: timeAt(n + 1),
    chat_messages: messages,
  });
}

/** Message `i` of a mixed chat: every tenth holds thinking, a call, a result and an attachment. */
export function mixedMessage(n: number, i: number, text = `TEXT-MARKER message ${i}`): JsonValue {
  const id = n * 100_000 + i;
  if (i % 10 === 5) {
    return assistant(id, [
      thinkingBlock(`THINK-SENTINEL ${i}\nmore thinking`),
      textBlock(`${text}\n\nA second paragraph.`),
      toolUseBlock('search', { query: `q ${i}`, pad: 'x'.repeat(1500) }),
      toolResultBlock([textBlock(`result ${i} ${'r'.repeat(3000)}`)], { name: 'search' }),
    ]);
  }
  if (i % 10 === 0) {
    return human(id, [textBlock(text)], {
      attachments: [
        attachment({
          file_name: `notes-${i}.txt`,
          extracted_content: `line\n${'a'.repeat(20_000)}`,
        }),
      ],
    });
  }
  return i % 2 === 0 ? human(id, [textBlock(text)]) : assistant(id, [textBlock(text)]);
}

/** Every file under `dir`, relative with `/`, sorted. */
export function filesUnder(dir: string, prefix = ''): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    const rel = prefix ? `${prefix}/${name}` : name;
    if (statSync(path).isDirectory()) out.push(...filesUnder(path, rel));
    else out.push(rel);
  }
  return out.sort();
}

export function readText(folder: string, rel: string): string {
  return readFileSync(join(folder, rel), 'utf8');
}

/** Part files, sorted by number. */
export function partFiles(folder: string): string[] {
  try {
    return readdirSync(join(folder, 'history/parts'))
      .filter((name) => /^part-\d+\.md$/.test(name))
      .sort((a, b) => Number(a.slice(5, -3)) - Number(b.slice(5, -3)))
      .map((name) => `history/parts/${name}`);
  } catch {
    return [];
  }
}

/** Code points of a string. */
export function codePoints(text: string): number {
  return [...text].length;
}
