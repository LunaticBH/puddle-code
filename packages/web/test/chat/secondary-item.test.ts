import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { chatEntry as e } from '../../src/dev/preview/chat';
import { SecondaryItem } from '../../src/features/chat/SecondaryItem';
import { buildTurns, type ChatItem } from '../../src/features/chat/state/turns';

/**
 * K17 review: a notice's line was cut to one line with an ellipsis, and its
 * whole text was only in the tooltip, which touch cannot reach (HUMANS.md).
 * A task's summary often ends with how the task ended ("failed with exit
 * code 1"), so at phone width or in a narrow pane the outcome was hidden. A
 * notice's line now wraps. Other secondary lines keep their one line.
 */

type Secondary = Exclude<ChatItem, { kind: 'message' }>;
const itemOf = (...entries: Parameters<typeof buildTurns>[0]): Secondary =>
  buildTurns(entries).at(-1)!.items.at(-1)! as Secondary;
const render = (item: Secondary) => renderToStaticMarkup(createElement(SecondaryItem, { item }));

const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The classes of the element whose text starts with `text`. */
function classesOf(html: string, text: string): string[] {
  const match = new RegExp(`<(?:p|span)([^>]*)>${escape(text)}`).exec(
    html.replaceAll('&quot;', '"'),
  );
  expect(match, text).not.toBeNull();
  return /class="([^"]*)"/.exec(match![1]!)?.[1]?.split(/\s+/) ?? [];
}

const SUMMARY =
  'Background command "pnpm --filter @puddle/daemon exec vitest run test/sessions/x.test.ts" failed with exit code 1';

describe('secondary item lines', () => {
  it("wraps a task notice's line, with or without a result to open", () => {
    const lone = render(itemOf(e.notice('n1', 1, 'task', SUMMARY)));
    expect(lone).not.toContain('<details');
    const loneClasses = classesOf(lone, SUMMARY);
    expect(loneClasses).not.toContain('truncate');
    expect(loneClasses).toContain('[overflow-wrap:anywhere]');

    const opened = render(itemOf(e.notice('n2', 1, 'task', `${SUMMARY}\nThe test timed out.`)));
    expect(opened).toContain('<details');
    const openedClasses = classesOf(opened, SUMMARY);
    expect(openedClasses).not.toContain('truncate');
    expect(openedClasses).toContain('[overflow-wrap:anywhere]');
  });

  it("wraps a queued message's line too", () => {
    const text = `Also check ${'the long path '.repeat(12)}when you are done`;
    expect(classesOf(render(itemOf(e.notice('q1', 1, 'queued', text))), text)).not.toContain(
      'truncate',
    );
  });

  it('keeps other lines to one line, with their whole text in the tooltip', () => {
    const command = render(itemOf(e.command('c1', 1, '/compact', null)));
    expect(classesOf(command, '/compact')).toContain('truncate');
    expect(command).toContain('title="/compact"');
  });
});
