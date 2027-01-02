import {
  ArrowLeftRight,
  Copy,
  Eraser,
  FoldVertical,
  GitFork,
  History,
  MessagesSquare,
  Play,
  ScrollText,
  type LucideIcon,
} from 'lucide-react';
import type { ChatTurn } from './state/turns';
import { ChatDisclosure, CutLine } from './ChatDisclosure';
import { markerDetailCut } from './item-details';
import { LazyAssistantText } from './lazy-assistant-text';
import { markerTitle, markerView, type MarkerGlyph } from './marker-view';
import { PeerMoveMarker } from './PeerMoveMarker';

/**
 * The chat's markers (chat-mode C12, roadmap 3.4): where the conversation was
 * cleared, resumed or forked into another placement, moved to another
 * account, resumed or compacted. Each is one centred line of secondary text
 * with a glyph, and its time in the tooltip. No rule or box around it
 * (HUMANS.md): space alone sets it apart, and it brightens on hover like the
 * chat's other secondary lines.
 */

const GLYPHS: Record<MarkerGlyph, LucideIcon> = {
  clear: Eraser,
  resume: History,
  fork: GitFork,
  switch: MessagesSquare,
  account: ArrowLeftRight,
  resumed: Play,
  compaction: FoldVertical,
  summary: ScrollText,
};

/** A divider turn whose items are all markers. */
export function MarkerTurn({ turn }: { turn: ChatTurn }) {
  return (
    <div
      data-chat-turn={turn.id}
      data-chat-turn-role="divider"
      className="chat-turn flex flex-col items-center gap-1.5 py-3 text-center text-xs"
    >
      {turn.items.map((item) => {
        const view = markerView(item);
        if (!view) return null;
        // A move (fork 117, peer agents X22) has its own line, with Cancel and its note.
        if (item.kind === 'event' && item.event.marker === 'peer_move')
          return <PeerMoveMarker key={item.id} itemId={item.id} event={item.event} view={view} />;
        const Glyph = GLYPHS[view.glyph];
        // A compaction summary opens to its text (C13), as Claude's prose.
        const summary =
          item.kind === 'marker' && item.entry.marker === 'compact_summary'
            ? item.entry.detail
            : null;
        if (summary)
          return (
            <ChatDisclosure
              key={item.id}
              data-chat-item={item.id}
              data-chat-item-kind={item.kind}
              className="chat-quiet w-full"
              summaryClassName="mx-auto"
              summary={
                <span data-chat-marker={view.glyph} title={markerTitle(view) ?? undefined}>
                  <Glyph aria-hidden="true" className={GLYPH} strokeWidth={1.75} />
                  {view.text}
                </span>
              }
            >
              <div className="mx-auto w-full max-w-[40rem] text-left text-sm">
                <LazyAssistantText source={summary} />
              </div>
              {item.kind === 'marker' && markerDetailCut(item.entry) ? (
                <div className="mx-auto w-full max-w-[40rem] text-left">
                  <CutLine />
                </div>
              ) : null}
            </ChatDisclosure>
          );
        return (
          <p
            key={item.id}
            data-chat-item={item.id}
            data-chat-item-kind={item.kind}
            data-chat-marker={view.glyph}
            title={markerTitle(view) ?? undefined}
            className={LINE}
          >
            <Glyph aria-hidden="true" className={GLYPH} strokeWidth={1.75} />
            {view.text}
          </p>
        );
      })}
    </div>
  );
}

/** The note that earlier copies of the conversation are kept beside it, at the top of the chat. */
export function ConflictCopiesNote({ text }: { text: string }) {
  return (
    <p data-chat-conflict-copies className={`${LINE} self-center text-center text-xs`}>
      <Copy aria-hidden="true" className={GLYPH} strokeWidth={1.75} />
      {text}
    </p>
  );
}

// The glyph sits in the text, so a line that wraps at phone width keeps it
// beside its first words and never loses its end.
const LINE = 'chat-secondary max-w-full text-balance [overflow-wrap:anywhere]';
const GLYPH = 'mr-1.5 inline-block size-3.5 align-[-0.15em]';
