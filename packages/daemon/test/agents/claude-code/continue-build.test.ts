import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import {
  CLAUDE_CONTINUE_GUIDE,
  CLAUDE_CONTINUE_SETTINGS,
  claudeContinueSeed,
} from '../../../src/agents/claude-code/continue.js';
import { HistoryError } from '../../../src/history/errors.js';
import { readContinueSource } from '../../../src/history/continue/source.js';
import { CHAT_ARTIFACT_INDEX } from '../../../src/worktrees/chat-project.js';
import { assistant, human, textBlock } from '../../helpers/claude-export.js';
import { archiveWorld, type ArchiveWorld } from '../../helpers/history-archive.js';
import { build, buildFolder, chatOf } from '../../helpers/history-continue.js';

/**
 * Claude's continue seed through M15a's real builder (memory and history
 * M15b): the seed files land byte for byte, and `.claude/settings.local.json`
 * needs the `.claude/` folder Claude's ordinary chat seed makes at prepare.
 * The chat is synthetic.
 */
describe("Claude's continue seed in a real build", () => {
  let world: ArchiveWorld;
  const folders: Array<ReturnType<typeof buildFolder>> = [];
  const fresh = () => {
    const made = buildFolder();
    folders.push(made);
    return made.folder;
  };

  beforeAll(async () => {
    world = archiveWorld();
    await world.importExport({
      conversations: [
        chatOf(1, [human(100_000, [textBlock('one')]), assistant(100_001, [textBlock('two')])]),
      ],
    });
  }, 120_000);
  afterEach(() => {
    for (const made of folders.splice(0)) made.dispose();
  });
  afterAll(() => {
    world?.dispose();
  });

  const seedFiles = () => claudeContinueSeed().files.map((file) => ({ ...file }));

  it('writes the guide and the settings byte for byte', async () => {
    const folder = fresh();
    mkdirSync(join(folder, '.claude'));
    await build(world, 1, folder, {}, { seedFiles: seedFiles(), header: CHAT_ARTIFACT_INDEX });
    expect(readFileSync(join(folder, 'history/CONTINUE.md'), 'utf8')).toBe(CLAUDE_CONTINUE_GUIDE);
    expect(readFileSync(join(folder, '.claude/settings.local.json'), 'utf8')).toBe(
      CLAUDE_CONTINUE_SETTINGS,
    );
    expect((await readContinueSource(folder)).state).toBe('whole');
  });

  it('is refused before any write without the .claude folder', async () => {
    const folder = fresh();
    const error = await build(
      world,
      1,
      folder,
      {},
      { seedFiles: seedFiles(), header: CHAT_ARTIFACT_INDEX },
    ).then(
      () => undefined,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(HistoryError);
    expect((error as HistoryError).code).toBe('history_continue_seed_invalid');
    expect((error as HistoryError).details).toEqual({ part: 2, reason: 'seed_parent' });
  });
});
