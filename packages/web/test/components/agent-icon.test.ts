import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { AgentIcon } from '../../src/components/agent-icon';

const icon = (type: string, strokeScale?: number) =>
  renderToStaticMarkup(createElement(AgentIcon, { type, className: 'size-4', strokeScale }));

describe('agent icons', () => {
  it('gives Antigravity lucide’s orbit glyph, not the fallback (K23)', () => {
    const markup = icon('antigravity');
    expect(markup).toContain('lucide-orbit');
    expect(markup).toContain('class="lucide lucide-orbit size-4"');
    expect(markup).not.toContain('lucide-user-round');
    expect(markup).toContain('aria-hidden="true"');
    // Thinned like the other marks at large sizes.
    expect(icon('antigravity', 0.5)).toContain('stroke-width="0.9"');
  });

  it('keeps the person glyph for an agent it does not know', () => {
    expect(icon('not-an-agent')).toContain('lucide-user-round');
  });
});
