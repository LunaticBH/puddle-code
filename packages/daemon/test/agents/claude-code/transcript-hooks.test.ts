import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { mkdir, mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import { claudeChatTranscript } from '../../../src/agents/claude-code/transcript/hooks.js';
import { locateClaudeTranscript } from '../../../src/agents/claude-code/transcript/locate.js';
import {
  claudeContentText,
  claudeLeafUuid,
} from '../../../src/agents/claude-code/transcript/records.js';
import { ClaudeTranscriptBuilder, textBlock } from '../../helpers/claude-transcript.js';

const REF = '00000000-0000-4000-8000-0000000000aa';
let config: string;

beforeEach(async () => {
  config = await mkdtemp(join(tmpdir(), 'puddle-claude-hooks-'));
});
afterEach(async () => {
  await rm(config, { recursive: true, force: true });
});

async function writeTranscript(key: string, body: string) {
  await mkdir(join(config, 'projects', key), { recursive: true });
  const path = join(config, 'projects', key, `${REF}.jsonl`);
  await writeFile(path, body);
  return path;
}

describe('locate', () => {
  it('finds the transcript and finds it again after it moves', async () => {
    const path = await writeTranscript('-synthetic-a', '');
    expect(await locateClaudeTranscript(config, REF)).toBe(path);
    await mkdir(join(config, 'projects', '-synthetic-b'));
    const moved = join(config, 'projects', '-synthetic-b', `${REF}.jsonl`);
    await rename(path, moved);
    expect(await claudeChatTranscript.locate(REF, { config_dir: config })).toBe(moved);
  });

  it('returns null for a missing transcript and for a ref that names a path', async () => {
    expect(await locateClaudeTranscript(config, REF)).toBeNull();
    await writeTranscript('-synthetic', '');
    for (const ref of ['../x', 'a/b', '..', '.hidden', 'a\\b', '']) {
      expect(await locateClaudeTranscript(config, ref)).toBeNull();
    }
  });
});

describe('subagentPath', () => {
  it('builds the subagent file beside the transcript for a hex id only', () => {
    const path = join('/store', '-key', `${REF}.jsonl`);
    expect(claudeChatTranscript.subagentPath(path, 'a1b2')).toBe(
      join('/store', '-key', REF, 'subagents', 'agent-a1b2.jsonl'),
    );
    for (const id of ['../x', 'A1B2', 'a'.repeat(65), '', 'a/b']) {
      expect(claudeChatTranscript.subagentPath(path, id)).toBeNull();
    }
    expect(claudeChatTranscript.subagentPath(join('/store', 'notes.txt'), 'a1')).toBeNull();
  });

  it('names the subagent file the guard expects, for a hex id only (C18)', () => {
    expect(claudeChatTranscript.subagentName('a1b2')).toBe('agent-a1b2.jsonl');
    for (const id of ['../x', 'A1B2', 'a'.repeat(65), '', 'a/b'])
      expect(claudeChatTranscript.subagentName(id)).toBeNull();
  });
});

describe('file names', () => {
  it('names the transcript after its ref', () => {
    expect(claudeChatTranscript.transcriptName(REF)).toBe(`${REF}.jsonl`);
  });

  it('reads the label of a conflict copy the merge kept, and nothing else', () => {
    const label = claudeChatTranscript.conflictCopyLabel;
    // The name the merge gives a colliding transcript (share.ts conflictName).
    const kept = claudeCode.conversationShare!.conflictName!(`${REF}.jsonl`, 'home', true);
    expect(label(kept!, REF)).toBe('home');
    expect(label(`${REF}.jsonl.home-2.conflict`, REF)).toBe('home-2');
    // A 64-character label with the suffix the merge adds while a name is taken.
    const long = 'a'.repeat(64);
    expect(label(`${REF}.jsonl.${long}-12.conflict`, REF)).toBe(`${long}-12`);
    for (const name of [
      `${REF}.jsonl`,
      `${REF}.jsonl.conflict`,
      `${REF}.jsonl..conflict`,
      `${REF}.jsonl.bad tag.conflict`,
      `${REF}.jsonl.${'a'.repeat(65)}.conflict`,
      `${REF}.jsonl.home.conflict.tmp`,
      `00000000-0000-4000-8000-000000000999.jsonl.home.conflict`,
    ])
      expect(label(name, REF)).toBeNull();
  });
});

describe('adapter wiring', () => {
  it('exposes the hook without an inspect member', () => {
    expect(claudeCode.chatTranscript).toBe(claudeChatTranscript);
    expect('inspect' in claudeChatTranscript).toBe(false);
  });

  it('gives the attention preview the same message text as the chat', async () => {
    const t = new ClaudeTranscriptBuilder();
    t.user('synthetic question');
    t.assistant([
      textBlock('first part'),
      { type: 'tool_use', id: 't', name: 'Bash', input: {} },
      textBlock('second part'),
    ]);
    await writeTranscript('-synthetic', t.jsonl());
    const account = { config_dir: config } as Parameters<
      NonNullable<typeof claudeCode.notificationOutput>
    >[1];
    expect(await claudeCode.notificationOutput!(REF, account)).toBe('first part\nsecond part');
    expect(claudeContentText('plain')).toBe('plain');
    expect(claudeContentText([textBlock('a'), { type: 'image' }, textBlock('b')])).toBe('a\nb');
    expect(claudeContentText(7)).toBe('');
  });

  it('reads the leaf a last-prompt record names', () => {
    expect(claudeLeafUuid({ type: 'last-prompt', leafUuid: 'uuid-1' })).toBe('uuid-1');
    expect(claudeLeafUuid({ type: 'user', leafUuid: 'uuid-1' })).toBeNull();
    expect(claudeLeafUuid({ type: 'last-prompt', leafUuid: 7 })).toBeNull();
  });
});
