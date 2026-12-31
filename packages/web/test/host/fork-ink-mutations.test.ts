import { describe, expect, it } from 'vitest';
import { skipContentMutations } from '../../src/features/host/background/fork-ink-mutations';

/** A changed element whose `closest` answers for the content selector as asked. */
const element = (insideContent: boolean) =>
  ({ nodeType: 1, closest: () => (insideContent ? {} : null) }) as unknown as Node;
/** A changed text node under an element. */
const text = (insideContent: boolean) =>
  ({ nodeType: 3, parentElement: element(insideContent) }) as unknown as Node;

const batch = (...targets: Node[]) =>
  targets.map((target) => ({ target })) as unknown as MutationRecord[];

function run(records: MutationRecord[]): number {
  let scans = 0;
  skipContentMutations(() => scans++)(records, {} as MutationObserver);
  return scans;
}

describe('the ink scan under page changes', () => {
  it('skips a batch that lies wholly inside terminal, chat or editor content', () => {
    expect(run(batch(element(true), element(true), text(true)))).toBe(0);
  });

  it('scans once for a batch with any change outside that content', () => {
    expect(run(batch(element(true), element(false), element(false)))).toBe(1);
  });

  it('scans for a text change outside content', () => {
    expect(run(batch(text(false)))).toBe(1);
  });
});
