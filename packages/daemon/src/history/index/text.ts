/**
 * What the history index stores of a message (memory and history M8a, D4).
 * Neutral to every agent: it reads only the projected transcript entries every
 * agent's hook produces and the archive reader's parts, and names no agent
 * and no tool (a test greps this file).
 *
 * A chat gives the text parts of user and assistant messages, as the
 * projection cut them, and the names of slash commands. Never thinking,
 * images, tool calls or tool results. An archive chat gives the prose of its
 * human and assistant messages, already unescaped by the reader, the names of
 * attachments, and the titles of the artifacts its table lists.
 */
import type { HistoryArchiveHeader, HistoryArchiveMessage, TranscriptEntry } from '@puddle/shared';

export type IndexRole = 'user' | 'assistant' | 'command' | 'artifact';

export interface IndexText {
  role: IndexRole;
  text: string;
  /** The record's uuid, which finds its line, or the archive message's. */
  uuid: string | null;
  at: string | null;
}

/** The rows one transcript line gives. */
export function chatTexts(entries: readonly TranscriptEntry[]): IndexText[] {
  const out: IndexText[] = [];
  for (const entry of entries) {
    if (entry.kind === 'message') {
      const text = entry.parts
        .flatMap((part) => (part.type === 'text' && part.text.trim() !== '' ? [part.text] : []))
        .join('\n');
      if (text !== '') out.push({ role: entry.role, text, uuid: entry.uuid, at: entry.at });
    } else if (entry.kind === 'command' && entry.name) {
      out.push({ role: 'command', text: entry.name, uuid: entry.uuid, at: entry.at });
    }
  }
  return out;
}

const ARCHIVE_ROLES: Readonly<Record<string, IndexRole>> = {
  human: 'user',
  assistant: 'assistant',
};

/** The row an archive message gives, or null when it has nothing to index. */
export function archiveText(message: HistoryArchiveMessage): IndexText | null {
  const role = message.sender === null ? undefined : ARCHIVE_ROLES[message.sender];
  if (!role) return null;
  const pieces: string[] = [];
  for (const part of message.parts) {
    if (part.type === 'prose' && part.text.trim() !== '') pieces.push(part.text);
    else if (part.type === 'attachment' && part.name) pieces.push(part.name);
  }
  if (pieces.length === 0) return null;
  return { role, text: pieces.join('\n'), uuid: message.uuid, at: message.time };
}

/** Artifact titles from a chat's table, each with the message that first mentions it. */
export function artifactTexts(
  header: HistoryArchiveHeader,
): Array<IndexText & { message: number | null }> {
  return header.entries
    .filter((entry) => entry.kind !== 'other' && entry.title.trim() !== '')
    .map((entry) => ({
      role: 'artifact' as const,
      text: entry.title,
      uuid: null,
      at: null,
      message: entry.message,
    }));
}
