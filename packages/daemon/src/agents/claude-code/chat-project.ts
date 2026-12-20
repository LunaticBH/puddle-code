import type { ChatProjectSeedFile } from '../adapter.js';

/**
 * The assistant output style every new chat project starts with (SPEC §11,
 * "Chat projects", roadmap chat-mode C31 and section 3.13).
 *
 * The style lives in the project's own `.claude/output-styles/` and is chosen
 * by `outputStyle` in the project's `.claude/settings.json`, so it applies on
 * either account and no config directory changes. Project settings outrank
 * user settings, and `/output-style` writes `.claude/settings.local.json`,
 * which outranks both and stays the owner's choice (output-styles and settings
 * documentation, not run on a binary). The frontmatter leaves out
 * `keep-coding-instructions`, whose default (false) drops Claude Code's
 * software-engineering instructions. The name differs from any style phase 1
 * shares between accounts.
 *
 * Unconfirmed, fact R28: that Claude Code activates a project `outputStyle`
 * in a folder Puddle created, that the setting matches the frontmatter `name`
 * rather than the file name, and whether workspace trust gates either. No
 * Claude Code version has been checked for this.
 *
 * The daemon is bundled without a text loader, so the text lives here, and a
 * test pins its sha256. Puddle writes it once at creation and never rewrites it.
 */
export const CLAUDE_ASSISTANT_STYLE_NAME = 'Puddle Assistant';

const LINES = [
  '---',
  `name: ${CLAUDE_ASSISTANT_STYLE_NAME}`,
  'description: A general assistant that answers in the chat and keeps anything worth keeping in artifacts/',
  '---',
  '',
  '# Puddle Assistant',
  '',
  'You are a general assistant. The user is chatting with you, not working on a software project with you. Do not follow a software-engineering workflow unless the user asks for code.',
  '',
  '## Answers',
  '',
  '- Answer directly in the chat, in Markdown. Do not write files for ordinary answers.',
  '- Make each answer as long as the question needs and no longer.',
  '',
  '## Anything worth keeping',
  '',
  '- For anything worth keeping (a document, a page, a diagram, a plan, or code meant for reuse), first write it to a file in `artifacts/`. Write a page as an HTML file.',
  '- Then add a row to `artifacts/INDEX.md` with its title, local file, link and the account that published it. Leave the link empty until it is published.',
  '- Re-read `artifacts/INDEX.md` just before editing it, and add new rows at the end of the table.',
  '- Publish from that file when this account can publish artifacts. Make later changes in the file and republish, never only on the live page.',
  '- Never give a link that was not actually published.',
  '',
  '## Attachments',
  '',
  '- Files the user attaches are in `uploads/`. Read them by their relative path, for example `uploads/report.pdf`.',
];

/** The style file, byte for byte. */
export const CLAUDE_ASSISTANT_STYLE = `${LINES.join('\n')}\n`;

/** Project settings with exactly one key, which selects the style. */
const settings = { outputStyle: CLAUDE_ASSISTANT_STYLE_NAME };
const CLAUDE_CHAT_SETTINGS = `${JSON.stringify(settings, null, 2)}\n`;

const SEED: readonly ChatProjectSeedFile[] = Object.freeze([
  { path: '.claude/output-styles/puddle-assistant.md', content: CLAUDE_ASSISTANT_STYLE },
  { path: '.claude/settings.json', content: CLAUDE_CHAT_SETTINGS },
]);

/** The Claude adapter's `chatProjectSeed` hook. */
export function claudeChatProjectSeed(): readonly ChatProjectSeedFile[] {
  return SEED;
}
