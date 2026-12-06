import { describe, expect, it } from 'vitest';
import { pendingOpenOptions } from '../../../src/features/workspace/tabs/pending-open';

describe('pendingOpenOptions', () => {
  it('opens a plain navigation as a preview without touching the view', () => {
    expect(pendingOpenOptions(null, 's1')).toEqual({ preview: true });
    expect('view' in pendingOpenOptions(null, 's1')).toBe(false);
  });

  it('ignores an intent for another session', () => {
    const intent = { session: 's2', pin: true, view: { stored: 'chat' as const } };
    const options = pendingOpenOptions(intent, 's1');
    expect(options).toEqual({ preview: true });
    expect('view' in options).toBe(false);
  });

  it('keeps a pinned gesture without a view', () => {
    const options = pendingOpenOptions({ session: 's1', pin: true }, 's1');
    expect(options).toEqual({ preview: false });
    expect('view' in options).toBe(false);
  });

  it('carries a cross-project native switch view into the opened tab', () => {
    const chat = { session: 's1', pin: true, view: { stored: 'chat' as const } };
    expect(pendingOpenOptions(chat, 's1')).toEqual({ preview: false, view: 'chat' });
    // A source at the default view clears any view the target tab stored.
    const fallback = { session: 's1', pin: false, view: { stored: undefined } };
    const reset = pendingOpenOptions(fallback, 's1');
    expect(reset.preview).toBe(true);
    expect('view' in reset && reset.view === undefined).toBe(true);
  });
});
