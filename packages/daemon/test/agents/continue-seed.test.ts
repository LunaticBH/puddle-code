import { existsSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import type { ContinueSeed } from '../../src/agents/adapter.js';
import { continueSeedDigest } from '../../src/agents/continue-seed.js';
import { disposeFixture, fakeAdapter, fixture } from '../helpers/daemon-fixtures.js';
import { FAKE_CONTINUE_SEED, fakeContinueSeed } from '../helpers/fake-continue-seed.js';

/** The agent-neutral continue seed digest and the fake agent's seed (memory and history M15b). */
type Body = Omit<ContinueSeed, 'digest'>;

const BODY: Body = {
  instructions: '# Continued chat\n\nA\n',
  files: [
    { path: 'history/CONTINUE.md', text: 'guide\n' },
    { path: 'notes/one.md', text: 'one\n' },
  ],
  editPaths: ['HANDOFF.md', 'docs/'],
};

describe('continueSeedDigest', () => {
  it('is a stable sha256 over the whole body', () => {
    const digest = continueSeedDigest(BODY);
    expect(continueSeedDigest(BODY)).toBe(digest);
    expect(digest).toMatch(/^sha256:[0-9a-f]{64}$/);
  });

  it('changes with any one character, and with the order of the files', () => {
    const digest = continueSeedDigest(BODY);
    const variants: Body[] = [
      { ...BODY, instructions: '# Continued chat\n\nB\n' },
      {
        ...BODY,
        files: [
          { path: 'history/CONTINUE.md', text: 'guide\n' },
          { path: 'notes/one.mx', text: 'one\n' },
        ],
      },
      { ...BODY, files: [{ path: 'history/CONTINUE.md', text: 'guidf\n' }, BODY.files[1]!] },
      { ...BODY, editPaths: ['HANDOFF.md', 'docx/'] },
      { ...BODY, files: [BODY.files[1]!, BODY.files[0]!] },
    ];
    for (const variant of variants) expect(continueSeedDigest(variant)).not.toBe(digest);
  });
});

describe("the fake agent's seed", () => {
  const fixtures: Array<ReturnType<typeof fixture>> = [];
  afterEach(() => {
    for (const f of fixtures.splice(0)) disposeFixture(f);
  });

  it('leaves no temporary home or repository behind', () => {
    const f = fixture({ continueSeed: true });
    expect(existsSync(f.paths.home)).toBe(true);
    expect(existsSync(f.repoPath)).toBe(true);
    disposeFixture(f);
    expect(existsSync(f.paths.home)).toBe(false);
    expect(existsSync(f.repoPath)).toBe(false);
    expect(() => disposeFixture(f)).not.toThrow();
  });

  it('carries its own digest', () => {
    const { digest, ...body } = FAKE_CONTINUE_SEED;
    expect(digest).toBe(continueSeedDigest(body));
    expect(Object.isFrozen(FAKE_CONTINUE_SEED)).toBe(true);
    expect(Object.isFrozen(FAKE_CONTINUE_SEED.files)).toBe(true);
    expect(Object.isFrozen(FAKE_CONTINUE_SEED.files[0])).toBe(true);
    expect(Object.isFrozen(FAKE_CONTINUE_SEED.editPaths)).toBe(true);
    const given = fakeContinueSeed(BODY);
    expect(given.digest).toBe(continueSeedDigest(BODY));
    expect(given.files).toEqual(BODY.files);
  });

  it('is offered only when asked for, on this platform too', () => {
    expect(fakeAdapter({ continueSeed: true }).continueSeed?.()).toBe(FAKE_CONTINUE_SEED);
    const given = fakeContinueSeed(BODY);
    expect(fakeAdapter({ continueSeed: given }).continueSeed?.()).toBe(given);
    expect(fakeAdapter({}).continueSeed).toBeUndefined();
    expect(fakeAdapter().continueSeed).toBeUndefined();
  });

  it("is the fixture's primary agent's only", () => {
    const f = fixture({ continueSeed: true, secondAgent: true });
    fixtures.push(f);
    expect(f.adapters.get('fake').continueSeed?.()).toBe(FAKE_CONTINUE_SEED);
    expect(f.adapters.get('fake2').continueSeed).toBeUndefined();
    const plain = fixture();
    fixtures.push(plain);
    expect(plain.adapters.get('fake').continueSeed).toBeUndefined();
  });
});
