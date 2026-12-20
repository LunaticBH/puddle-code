import type { ArtifactChatPromptInput } from '../adapter.js';

/**
 * Claude Code's artifact chat prompts (artifacts and schedules A3, roadmap 3.3,
 * D22). Each is the first message of a new interactive chat. Puddle never
 * publishes, reads or updates an artifact: Claude does, with its own Artifact
 * tool, on the account the chat runs on.
 *
 * - Publish fills in the row's link and the account label.
 * - Republish publishes the local file as a new artifact and adds a row at the
 *   end of the table. It never names the earlier link, so Claude cannot try
 *   to read a page another account published (D22, fact F13).
 * - Update in place reads the live page first, as the standing rules ask, and
 *   asks before saving over the local file.
 * - Save live page reads the live page and asks before saving, and publishes
 *   nothing.
 *
 * Unconfirmed on a real Claude: that a launch prompt counts as typed, so
 * publishing needs no permission question (fact F1), that another account
 * cannot update an artifact (F3) or read a private one (F13). No Claude Code
 * version was checked for these texts.
 *
 * The fixed text holds no double quote, percent sign or exclamation mark,
 * which a Windows batch launcher refuses. The core refuses a prompt holding
 * one when the agent starts through cmd.exe. The title comes from the index,
 * which a repository or an earlier chat may have written, so it goes inside
 * backticks with its own backticks removed, named as the index title, and
 * cannot read as a sentence of the request. The link is the canonical address
 * built from its id, and the label is the owner's own name for the account.
 */
export function claudeArtifactChatPrompt(input: ArtifactChatPromptInput): string {
  const file = `\`${input.file}\``;
  const title = `the index title \`${input.title.replaceAll('`', '')}\``;
  const index = '`artifacts/INDEX.md`';
  switch (input.mode) {
    case 'publish':
      return [
        `Publish ${file} as a new artifact, and give it ${title}.`,
        `Then re-read ${index} just before editing it. In the row for ${file}, fill in the new link and ${input.label} as the publishing account. If the table has no row for it, add one at the end of the table.`,
        'Reply with the link.',
      ].join(' ');
    case 'republish':
      return [
        `Publish ${file} from the local file as a new artifact, and give it ${title}.`,
        'Do not read or update the earlier link: this account may not be able to open it.',
        `Then re-read ${index} just before editing it, and add one row at the end of the table with the same title and local file, the new link and ${input.label} as the publishing account. Keep the earlier row as it is.`,
        'Reply with the new link.',
      ].join(' ');
    case 'update':
      return [
        `This account published the artifact with ${title} at ${input.link ?? ''} from ${file}.`,
        'Read the live page first. If it has changes the local file lacks, show them to me and ask before saving over the local file.',
        `Then publish ${file} to the same link and reply with it.`,
        `Leave ${index} alone unless the publishing account of its row is not ${input.label}.`,
      ].join(' ');
    case 'save-live':
      return [
        `Read the live page of the artifact with ${title} at ${input.link ?? ''} and show me how it differs from ${file}.`,
        'Then ask before saving over the local file, and do not publish anything.',
      ].join(' ');
  }
}
