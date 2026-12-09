import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { HostStoppedState } from '../../src/features/host-shutdown/stopped-store';

/**
 * What a stopped window says, in the strip and in the dialog's "Puddle is stopped" view, for
 * every window: the state comes from the window's own stopped store, never from a dialog that
 * followed the attempt.
 */

const state = vi.hoisted(() => ({
  current: {
    phase: 'stopped',
    startFailed: false,
    starting: false,
    supervisorLeft: false,
  } as HostStoppedState,
}));
vi.mock('../../src/features/host-shutdown/stopped', () => ({
  useHostStopped: () => state.current,
  hostStopped: { start: async () => 'failed' },
}));

import {
  SUPERVISOR_LEFT,
  startFailedLine,
  stoppedStripLine,
} from '../../src/features/host-shutdown/copy';
import { StoppedNotes } from '../../src/features/host-shutdown/ShutdownViews';
import { StoppedStrip } from '../../src/features/host-shutdown/StoppedStrip';

const stopped = (fields: Partial<HostStoppedState>): HostStoppedState => ({
  phase: 'stopped',
  startFailed: false,
  starting: false,
  supervisorLeft: false,
  ...fields,
});
// The markup escapes apostrophes.
const text = (html: string) => html.replaceAll('&#x27;', "'");

afterEach(() => {
  state.current = stopped({});
});

describe('the stopped strip', () => {
  it('says only that Puddle is stopped after a stop that finished', () => {
    expect(stoppedStripLine(stopped({}))).toBe('Puddle is stopped.');
    expect(text(renderToStaticMarkup(createElement(StoppedStrip)))).toContain(
      'Puddle is stopped.</span>',
    );
  });

  it('says the Windows supervisor did not exit in every window that knows it', () => {
    const line = stoppedStripLine(stopped({ supervisorLeft: true }));
    expect(line).toBe(`Puddle is stopped. ${SUPERVISOR_LEFT}`);
    state.current = stopped({ supervisorLeft: true });
    expect(text(renderToStaticMarkup(createElement(StoppedStrip)))).toContain(line);
  });

  it('says what a failed Start means, and that it is starting', () => {
    expect(stoppedStripLine(stopped({ startFailed: true, supervisorLeft: true }))).toBe(
      startFailedLine(true),
    );
    expect(stoppedStripLine(stopped({ startFailed: true }))).toBe(startFailedLine(false));
    expect(stoppedStripLine(stopped({ starting: true, supervisorLeft: true }))).toBe(
      'Starting Puddle.',
    );
  });
});

describe("the dialog's stopped view", () => {
  const render = (fields: Partial<HostStoppedState>) =>
    text(renderToStaticMarkup(createElement(StoppedNotes, { state: stopped(fields) })));

  it('adds nothing after a stop that finished', () => {
    expect(render({})).toBe('');
  });

  it('carries the supervisor line when the supervisor did not exit', () => {
    expect(render({ supervisorLeft: true })).toContain(SUPERVISOR_LEFT);
  });

  it('shows why a Start failed, which the hidden strip cannot', () => {
    const html = render({ startFailed: true, supervisorLeft: true });
    expect(html).toContain(startFailedLine(true));
    expect(html).toContain('role="alert"');
    expect(render({ startFailed: true })).toContain(startFailedLine(false));
  });
});
