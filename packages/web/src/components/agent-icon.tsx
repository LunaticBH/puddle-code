import { Orbit, UserRound } from 'lucide-react';

/**
 * Brand marks for the coding agents puddle drives, drawn to match lucide's
 * currentColor + `size-*` convention so they drop in wherever a lucide icon
 * would. Antigravity uses lucide's own orbit glyph rather than any of Google's
 * artwork. An unknown agent falls back to the neutral person glyph. Keyed off the
 * adapter's `agent_type` id ('claude-code', 'codex', 'opencode', 'gemini-cli',
 * 'antigravity'): see packages/daemon/src/agents/.
 */

/**
 * SVG strokes scale with the rendered box, so a mark drawn for a 12px inline
 * row rasterises visibly heavier at the collapsed rail's 20px. `strokeScale`
 * multiplies each mark's own tuned width (preserving their relative weights)
 * so large renditions can thin the lines back; the filled Gemini mark has no
 * stroke to thin and ignores it.
 */
interface MarkProps {
  className?: string;
  strokeScale?: number;
}

/** The Claude spark: a radial burst of blades from a single centre. */
function ClaudeMark({ className, strokeScale = 1 }: MarkProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8 * strokeScale}
      strokeLinecap="round"
      aria-hidden
    >
      {/* long blades */}
      <line x1="12" y1="12" x2="22" y2="12" />
      <line x1="12" y1="12" x2="17" y2="20.66" />
      <line x1="12" y1="12" x2="7" y2="20.66" />
      <line x1="12" y1="12" x2="2" y2="12" />
      <line x1="12" y1="12" x2="7" y2="3.34" />
      <line x1="12" y1="12" x2="17" y2="3.34" />
      {/* short blades */}
      <line x1="12" y1="12" x2="17.63" y2="15.25" />
      <line x1="12" y1="12" x2="12" y2="18.5" />
      <line x1="12" y1="12" x2="6.37" y2="15.25" />
      <line x1="12" y1="12" x2="6.37" y2="8.75" />
      <line x1="12" y1="12" x2="12" y2="5.5" />
      <line x1="12" y1="12" x2="17.63" y2="8.75" />
    </svg>
  );
}

/** The Codex blossom: three interlocking petals about a shared centre. */
function CodexMark({ className, strokeScale = 1 }: MarkProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.6 * strokeScale}
      aria-hidden
    >
      <ellipse cx="12" cy="12" rx="4" ry="9" />
      <ellipse cx="12" cy="12" rx="4" ry="9" transform="rotate(60 12 12)" />
      <ellipse cx="12" cy="12" rx="4" ry="9" transform="rotate(120 12 12)" />
    </svg>
  );
}

/** The OpenCode block: a square bracket pair around a solid core. */
function OpenCodeMark({ className, strokeScale = 1 }: MarkProps) {
  return (
    <svg
      viewBox="0 0 24 24"
      className={className}
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8 * strokeScale}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <path d="M8 4H4v16h4" />
      <path d="M16 4h4v16h-4" />
      <rect x="10.5" y="10.5" width="3" height="3" fill="currentColor" stroke="none" />
    </svg>
  );
}

/** The Gemini spark: a four-pointed star with concave sides. */
function GeminiMark({ className }: { className?: string }) {
  return (
    <svg viewBox="0 0 24 24" className={className} fill="currentColor" aria-hidden>
      <path d="M12 1.5c0 5.8 4.7 10.5 10.5 10.5C16.7 12 12 16.7 12 22.5 12 16.7 7.3 12 1.5 12 7.3 12 12 7.3 12 1.5Z" />
    </svg>
  );
}

/** Picks the brand mark for an agent type, or the neutral person fallback. */
export function AgentIcon({
  type,
  className,
  strokeScale = 1,
}: {
  type: string;
  className?: string;
  /** Thins (or thickens) the mark's lines — see `MarkProps`. */
  strokeScale?: number;
}) {
  switch (type) {
    case 'claude-code':
      return <ClaudeMark className={className} strokeScale={strokeScale} />;
    case 'codex':
      return <CodexMark className={className} strokeScale={strokeScale} />;
    case 'opencode':
      return <OpenCodeMark className={className} strokeScale={strokeScale} />;
    case 'gemini-cli':
      return <GeminiMark className={className} />;
    case 'antigravity':
      return <Orbit className={className} strokeWidth={1.8 * strokeScale} aria-hidden />;
    default:
      return <UserRound className={className} strokeWidth={2 * strokeScale} />;
  }
}
