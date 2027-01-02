import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { FORK_FLOORS } from '../../src/fork/floors.js';
import { FORK_PROTOCOL_VERSION } from '../../src/fork/protocol.js';

// The mapping table from application minors to fork features
// (docs/roadmap/fork-protocol-counter.md D2 and 5.2). Fork n is what 28.n meant for n from 47
// to 120, and 121 is the introduction of the counter itself.
const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..', '..');
const protocolSource = readFileSync(join(root, 'packages/shared/src/protocol.ts'), 'utf8');

/** The text of each `// fork n:` comment entry of protocol.ts, its continuation lines joined. */
function entries(): Map<number, string> {
  const found = new Map<number, string>();
  let current: number | null = null;
  for (const line of protocolSource.split('\n')) {
    const start = /^\/\/ fork (\d+): ?(.*)$/.exec(line);
    if (start) {
      current = Number(start[1]);
      found.set(current, start[2]!);
    } else if (
      current !== null &&
      line.startsWith('// ') &&
      !/^\/\/ (\d+\.\d+|fork \d+:)/.test(line)
    ) {
      found.set(current, `${found.get(current)!} ${line.slice(3)}`);
    } else {
      current = null;
    }
  }
  return found;
}

describe('the fork floor mapping table', () => {
  it('numbers fork features 47 to 121 in order, each once', () => {
    expect(FORK_FLOORS.map(({ fork }) => fork)).toEqual(
      Array.from({ length: 75 }, (_, index) => 47 + index),
    );
  });

  it('maps 47 to 120 to the application minor of the same number', () => {
    for (const { fork, application } of FORK_FLOORS.filter(({ fork }) => fork <= 120))
      expect(application, `fork ${fork}`).toEqual({ major: 28, minor: fork });
  });

  it('gives the introduction no application minor', () => {
    const last = FORK_FLOORS.at(-1)!;
    expect(last.fork).toBe(FORK_PROTOCOL_VERSION);
    expect(last.application).toBeNull();
  });

  it('names a phrase of the comment line of each mapped entry', () => {
    const lines = entries();
    for (const { fork, application, phrase } of FORK_FLOORS) {
      expect(phrase.length, `fork ${fork}`).toBeGreaterThan(3);
      if (application) expect(lines.get(application.minor), `fork ${fork}`).toContain(phrase);
    }
  });

  it('never reaches above this build', () => {
    for (const { fork } of FORK_FLOORS) expect(fork).toBeLessThanOrEqual(FORK_PROTOCOL_VERSION);
  });
});
