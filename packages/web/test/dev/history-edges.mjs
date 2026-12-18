/* global document */
// Where the texts of past-chat search results start (M11c): a conversation's title, an open
// hit's role line and snippet, and a closed hit's, each by its own text box, never its row's.
import assert from 'node:assert/strict';

/** The left edges, in px, of every title, open hit and closed hit text on the page. */
export function historyTextEdges(page) {
  return page.evaluate(() => {
    const left = (selector) =>
      [...document.querySelectorAll(selector)].map(
        (element) => Math.round(element.getBoundingClientRect().left * 100) / 100,
      );
    return {
      title: left('[data-history-conversation] > :first-child bdi'),
      open: left('[data-history-hit] bdi'),
      openRole: left('[data-history-hit] > :first-child > :first-child'),
      closed: left('[data-history-hit-closed] bdi'),
      closedRole: left('[data-history-hit-closed] > :first-child > :first-child'),
    };
  });
}

/** Every text in `edges` starts at the first title's x, within half a pixel. */
export function assertOneEdge(edges, label) {
  const seen = Object.fromEntries(
    Object.entries(edges).map(([kind, values]) => [kind, [...new Set(values)]]),
  );
  console.log(`Left edges (${label}), each x seen: ${JSON.stringify(seen)}`);
  const [start] = edges.title;
  assert.notEqual(start, undefined, `${label}: a title shows`);
  for (const [kind, values] of Object.entries(edges))
    for (const value of values)
      assert.ok(
        Math.abs(value - start) <= 0.5,
        `${label}: the ${kind} text starts at ${value}, the title at ${start}`,
      );
}
