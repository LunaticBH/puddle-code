import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { estimateContinue } from '../../../src/history/continue/estimate.js';
import { archiveWorld, PROFILE, type ArchiveWorld } from '../../helpers/history-archive.js';
import { uuidFor } from '../../helpers/claude-export.js';
import { build, buildFolder, chatOf, mixedMessage } from '../../helpers/history-continue.js';
import { human, textBlock } from '../../helpers/claude-export.js';

describe('continue estimate', () => {
  let world: ArchiveWorld;
  const folders: Array<ReturnType<typeof buildFolder>> = [];
  beforeAll(async () => {
    world = archiveWorld();
    const messages = [];
    for (let i = 0; i < 600; i++) messages.push(mixedMessage(30, i));
    const links = Array.from({ length: 50 }, (_, i) => `https://claude.ai/artifact/e_${i}`).join(
      ' ',
    );
    messages[1] = human(3_000_001, [textBlock(links)]);
    await world.importExport({ conversations: [chatOf(30, messages)] });
  }, 120_000);
  afterAll(() => {
    for (const folder of folders) folder.dispose();
    world?.dispose();
  });
  const source = () => ({ profilesDir: world.profilesDir, profile: PROFILE, uuid: uuidFor(30) });

  it('counts what the build makes and changes no file', async () => {
    const before = world.mtimes();
    const tree = world.tree();
    const estimate = await estimateContinue(source(), { cancelled: () => false });
    expect(world.tree()).toEqual(tree);
    expect(world.mtimes()).toEqual(before);
    const folder = buildFolder();
    folders.push(folder);
    const built = await build(world, 30, folder.folder);
    expect(estimate).toEqual({
      parts: built.parts,
      tokens: built.tokens,
      complete: true,
      artifacts: built.artifacts,
    });
  });

  it('answers incomplete past its deadline, with whole artifact counts', async () => {
    const full = await estimateContinue(source(), { cancelled: () => false });
    let now = 0;
    let calls = 0;
    const clock = () => {
      calls++;
      // The first call starts the deadline. Checks after the header move on.
      if (calls === 5) now = 2_001;
      return now;
    };
    const cut = await estimateContinue(source(), { cancelled: () => false, clock });
    expect(cut.complete).toBe(false);
    expect(cut.parts).toBeLessThan(full.parts);
    expect(cut.tokens).toBeLessThan(full.tokens);
    expect(cut.artifacts).toEqual(full.artifacts);
    expect(full.artifacts.to_pull.app_artifact).toBe(50);
  });

  it('answers cancelled when cancelled', async () => {
    await expect(estimateContinue(source(), { cancelled: () => true })).rejects.toMatchObject({
      code: 'history_continue_cancelled',
    });
  });
});
