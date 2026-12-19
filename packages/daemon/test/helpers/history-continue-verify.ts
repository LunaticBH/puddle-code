/**
 * The continue tests' own reading of an archive file and of a build's parts
 * (memory and history M15a). The archive is walked with the archive's line
 * reader, not with the planner, and the parts are read back as plain lines,
 * so "nothing lost" is checked by code that shares nothing with the builder
 * but the archive's own classifier.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ArchiveLines, type ArchiveLine } from '../../src/history/archive/fences.js';
import { partFiles } from './history-continue.js';

export interface FenceSeen {
  kind: string;
  content: Buffer;
}

export interface MessageSeen {
  n: number;
  prose: string[];
  fences: FenceSeen[];
}

/** The messages of an archive file as the archive's line reader classifies them. */
export function archiveMessages(path: string): MessageSeen[] {
  const bytes = readFileSync(path);
  const lines: ArchiveLine[] = [];
  const reader = new ArchiveLines((line) => lines.push(line));
  reader.push(bytes);
  reader.end();
  const out: MessageSeen[] = [];
  let inBody = false;
  let heading = false;
  let fence: { kind: string; start: number } | null = null;
  for (const line of lines) {
    const text = bytes.toString('utf8', line.start, line.contentEnd);
    if (!inBody) {
      if (line.kind === 'text' && text === '## Messages') inBody = true;
      continue;
    }
    const current = out.at(-1);
    if (line.kind === 'marker') {
      out.push({ n: line.fields.number, prose: [], fences: [] });
      heading = true;
    } else if (heading) {
      heading = false;
    } else if (line.kind === 'opener') {
      fence = { kind: line.info.kind, start: line.end };
    } else if (line.kind === 'closer') {
      current!.fences.push({
        kind: fence!.kind,
        content: bytes.subarray(fence!.start, line.start),
      });
      fence = null;
    } else if (line.kind === 'text' && current) {
      current.prose.push(text);
    }
  }
  return out;
}

const MARK = ' ↩';
const OPENER = /^(`{3,})(thinking|tool-call|tool-result|attachment|unknown)(?: |$)/;
const CUT =
  /^<!-- puddle:note (?:Tool call|Tool result|Attachment text|Unrecognised block) cut: (\d+) of (\d+) bytes shown\. The whole (?:call|result|text|block) is in history\/transcript\.md, message (\d+)\. -->$/;
const THINKING =
  /^<!-- puddle:note Thinking left out: (\d+) bytes\. It is in history\/transcript\.md, message (\d+)\. -->$/;
const CONTINUES = /^<!-- puddle:note Message (\d+) continues (?:in|from) part (\d+)\. -->$/;
const ESCAPED_PIECE =
  /^\\(\\*(?:<!-- puddle:|`{3,}(?:thinking|tool-call|tool-result|attachment|unknown)(?:[ \t\r]|$)))/;

export interface PartFence {
  kind: string;
  kept: string;
  shown: number | null;
  total: number | null;
  thinking: number | null;
}

export interface PartMessage {
  n: number;
  prose: string[];
  fences: PartFence[];
  parts: number[];
}

/** Joins the pieces of one cut line. Later prose pieces lose the backslash their escape added. */
function joinPieces(pieces: string[], prose: boolean): string {
  let line = '';
  pieces.forEach((piece, index) => {
    let text = index > 0 && prose ? piece.replace(ESCAPED_PIECE, '$1') : piece;
    if (index < pieces.length - 1) text = text.slice(0, -MARK.length);
    line += text;
  });
  return line;
}

/** The messages of a build's parts, read back line by line. */
export function partMessages(folder: string): PartMessage[] {
  const out: PartMessage[] = [];
  for (const [index, rel] of partFiles(folder).entries()) {
    const part = index + 1;
    const lines = readFileSync(join(folder, rel), 'utf8').split('\n');
    if (lines.pop() !== '') throw new Error(`${rel} does not end with a newline`);
    let i = 5;
    let pieces: string[] = [];
    const flush = () => {
      if (pieces.length > 0) out.at(-1)!.prose.push(joinPieces(pieces, true));
      pieces = [];
    };
    while (i < lines.length) {
      const line = lines[i]!;
      const continues = CONTINUES.exec(line);
      if (continues) {
        flush();
        const message = out.at(-1)!;
        if (message.n !== Number(continues[1])) throw new Error('continues names another message');
        if (!message.parts.includes(part)) message.parts.push(part);
        i++;
        continue;
      }
      if (line.startsWith('<!-- puddle:m ')) {
        flush();
        out.push({ n: Number(line.split(' ')[2]), prose: [], fences: [], parts: [part] });
        i += 2;
        continue;
      }
      const message = out.at(-1)!;
      const thinking = THINKING.exec(line);
      if (thinking) {
        flush();
        message.fences.push({
          kind: 'thinking',
          kept: '',
          shown: null,
          total: null,
          thinking: Number(thinking[1]),
        });
        i++;
        continue;
      }
      const opener = OPENER.exec(line);
      if (opener && pieces.length === 0) {
        const ticks = opener[1]!;
        const kept: string[] = [];
        let fencePieces: string[] = [];
        i++;
        while (lines[i] !== ticks) {
          const content = lines[i]!;
          fencePieces.push(content);
          if (!content.endsWith(MARK)) {
            kept.push(joinPieces(fencePieces, false));
            fencePieces = [];
          }
          i++;
        }
        if (fencePieces.length > 0) kept.push(joinPieces(fencePieces, false));
        i++;
        const cut = CUT.exec(lines[i] ?? '');
        const fence: PartFence = {
          kind: opener[2]!,
          kept: kept.map((k) => `${k}\n`).join(''),
          shown: null,
          total: null,
          thinking: null,
        };
        if (cut) {
          fence.shown = Number(cut[1]);
          fence.total = Number(cut[2]);
          i++;
        }
        message.fences.push(fence);
        continue;
      }
      pieces.push(line);
      if (!line.endsWith(MARK)) flush();
      i++;
    }
    flush();
  }
  return out;
}
