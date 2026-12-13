import { describe, expect, it } from 'vitest';
import type { TabRef, TerminalTabView } from '@puddle/shared';
import { showsLoneEdge } from '../../../src/features/workspace/panes/lone-edge';

/**
 * K20: an agent tab alone in its pane keeps its chip when it offers the chat,
 * so its Chat and Terminal toggle never waits in the edge's hover tray. Every
 * other lone tab keeps the thin edge.
 */
const agent: TabRef = { type: 'terminal', session: 'agent' };
const shell: TabRef = { type: 'terminal', session: 'shell' };
const file: TabRef = { type: 'editor', tab: { session: 's', path: 'README.md' } };
const views: Record<string, TerminalTabView | null> = { agent: 'chat', shell: null };
const viewOf = (ref: Extract<TabRef, { type: 'terminal' }>) => views[ref.session] ?? null;

describe('which pane shows its tab as the thin edge (K20)', () => {
  it('keeps the chip for a lone agent tab that offers the chat, in either view', () => {
    expect(showsLoneEdge([agent], viewOf)).toBe(false);
    expect(showsLoneEdge([agent], () => 'terminal')).toBe(false);
  });

  it('keeps the edge for every other lone tab', () => {
    expect(showsLoneEdge([shell], viewOf)).toBe(true);
    expect(showsLoneEdge([file], viewOf)).toBe(true);
    // A host whose version is still loading offers no chat yet.
    expect(showsLoneEdge([agent], () => null)).toBe(true);
  });

  it('never shows the edge for an empty pane or one with more tabs', () => {
    expect(showsLoneEdge([], viewOf)).toBe(false);
    expect(showsLoneEdge([shell, file], viewOf)).toBe(false);
    expect(showsLoneEdge([agent, shell], viewOf)).toBe(false);
  });
});
