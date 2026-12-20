import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { claudeCode } from '../../../src/agents/claude-code/index.js';
import {
  CLAUDE_ASSISTANT_STYLE,
  CLAUDE_ASSISTANT_STYLE_NAME,
  claudeChatProjectSeed,
} from '../../../src/agents/claude-code/chat-project.js';

/**
 * The bundled assistant output style for chat projects (roadmap chat-mode
 * C31, section 3.13). Whether Claude picks it up from project settings, and
 * whether workspace trust gates it, is fact R28 and unconfirmed: these tests
 * pin the text Puddle writes, not Claude's behaviour.
 */
const STYLE_SHA256 = '244d067687d4578aa372173b84bf15e761d519a7e89055a262ac21398912ed5b';

const sha256 = (value: string) => createHash('sha256').update(value).digest('hex');

function file(path: string): string {
  const found = claudeChatProjectSeed().find((entry) => entry.path === path);
  if (!found) throw new Error(`no seed file ${path}`);
  return found.content;
}

describe('assistant output style', () => {
  it('is the pinned text, byte for byte', () => {
    expect(sha256(CLAUDE_ASSISTANT_STYLE)).toBe(STYLE_SHA256);
    expect(CLAUDE_ASSISTANT_STYLE.includes('\r')).toBe(false);
  });

  it('is named Puddle Assistant and keeps no coding instructions', () => {
    const style = file('.claude/output-styles/puddle-assistant.md');
    expect(style).toBe(CLAUDE_ASSISTANT_STYLE);
    const frontmatter = /^---\n([\s\S]*?)\n---\n/.exec(style)?.[1];
    expect(frontmatter).toBeDefined();
    expect(frontmatter).toMatch(/^name: Puddle Assistant$/m);
    expect(frontmatter).toMatch(/^description: \S/m);
    expect(CLAUDE_ASSISTANT_STYLE_NAME).toBe('Puddle Assistant');
    // Left out, so Claude's default (false) drops its software-engineering prompt.
    expect(style).not.toMatch(/keep-coding-instructions/);
  });

  it('says each instruction section 3.13 requires', () => {
    const text = CLAUDE_ASSISTANT_STYLE.replace(/\s+/g, ' ');
    for (const phrase of [
      // 1. A general assistant, no engineering workflow unless asked for code.
      'You are a general assistant.',
      'Do not follow a software-engineering workflow unless the user asks for code.',
      // 2. Answer in the chat.
      'Answer directly in the chat, in Markdown.',
      'Do not write files for ordinary answers.',
      // 3. Write to artifacts/ first, then a row in the index.
      'first write it to a file in `artifacts/`',
      'add a row to `artifacts/INDEX.md` with its title, local file, link and the account ' +
        'that published it',
      // Artifacts and schedules A3: re-read the index, and new rows go last.
      'Re-read `artifacts/INDEX.md` just before editing it, and add new rows at the end of the ' +
        'table.',
      // 4. Publish from the file, never an unpublished link.
      'Publish from that file when this account can publish artifacts.',
      'Never give a link that was not actually published.',
      // 5. Attachments.
      'Files the user attaches are in `uploads/`.',
      'Read them by their relative path',
    ])
      expect(text, phrase).toContain(phrase);
  });

  it('follows the writing rules: no em dashes and no semicolons', () => {
    expect(CLAUDE_ASSISTANT_STYLE).not.toContain('—');
    expect(CLAUDE_ASSISTANT_STYLE).not.toContain(';');
  });
});

describe('chat project seed', () => {
  it('selects the style in project settings with exactly outputStyle', () => {
    expect(JSON.parse(file('.claude/settings.json'))).toEqual({
      outputStyle: 'Puddle Assistant',
    });
  });

  it('holds only relative paths inside the project .claude folder', () => {
    const paths = claudeChatProjectSeed().map((entry) => entry.path);
    expect(paths.sort()).toEqual([
      '.claude/output-styles/puddle-assistant.md',
      '.claude/settings.json',
    ]);
  });

  it('is the hook the Claude adapter offers', () => {
    expect(claudeCode.chatProjectSeed).toBe(claudeChatProjectSeed);
  });
});
