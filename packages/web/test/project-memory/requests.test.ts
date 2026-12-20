import { describe, expect, it } from 'vitest';
import {
  listProjectMemory,
  memoryFilePath,
  readMemoryFile,
  writeMemoryFile,
} from '../../src/features/project-memory/requests';

const PROJECT = '00000000c2';
const PLACE = 'previewsharedplace0001';
const SHA = 'a'.repeat(64);

/** A stand-in for `api` that records each call and answers `reply`. */
function stub(reply: unknown) {
  const calls: unknown[][] = [];
  const call = (async (...args: unknown[]) => {
    calls.push(args);
    return reply;
  }) as never;
  return { call, calls };
}

const list = {
  project_id: PROJECT,
  shared_config: true,
  agents: [{ agent_type: 'claude-code', state: 'found', reason: null, places: [], refused: 0 }],
};

const file = {
  place: PLACE,
  name: 'MEMORY.md',
  size: 6,
  mtime_ms: 1,
  text: '# Hi\n',
  shown_bytes: 6,
  sha256: SHA,
  read_only: [],
  editable: true,
};

describe('memoryFilePath', () => {
  const at = (name: string) => memoryFilePath(PROJECT, PLACE, name);

  it('encodes the place and the name as path segments', () => {
    expect(at('travel notes.md')).toBe(
      `/api/projects/${PROJECT}/memory/${PLACE}/travel%20notes.md`,
    );
    expect(at('50% off + more #1.md')).toBe(
      `/api/projects/${PROJECT}/memory/${PLACE}/50%25%20off%20%2B%20more%20%231.md`,
    );
    expect(at('a?b.md')).toBe(`/api/projects/${PROJECT}/memory/${PLACE}/a%3Fb.md`);
    expect(at('a/b.md')).toBe(`/api/projects/${PROJECT}/memory/${PLACE}/a%2Fb.md`);
    expect(at('<img src=x onerror=alert(1)>.md')).toBe(
      `/api/projects/${PROJECT}/memory/${PLACE}/%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E.md`,
    );
    expect(at('notes 🦆.md')).toBe(
      `/api/projects/${PROJECT}/memory/${PLACE}/notes%20%F0%9F%A6%86.md`,
    );
  });

  it('encodes the place id too, so no id can add a segment', () => {
    expect(memoryFilePath(PROJECT, 'a/b', 'MEMORY.md')).toBe(
      `/api/projects/${PROJECT}/memory/a%2Fb/MEMORY.md`,
    );
  });
});

describe('listProjectMemory', () => {
  it('reads the list once and parses it', async () => {
    const { call, calls } = stub(list);
    const signal = new AbortController().signal;
    await expect(listProjectMemory(PROJECT, signal, call)).resolves.toEqual(list);
    expect(calls).toEqual([['GET', `/api/projects/${PROJECT}/memory`, undefined, signal]]);
  });

  it('throws on a body that does not parse, never answering part of a list', async () => {
    const { call } = stub({ project_id: PROJECT, agents: 'broken' });
    await expect(listProjectMemory(PROJECT, undefined, call)).rejects.toThrow();
  });
});

describe('readMemoryFile', () => {
  it('reads the file at its encoded path and parses it', async () => {
    const { call, calls } = stub({ ...file, name: 'travel notes.md' });
    const signal = new AbortController().signal;
    await readMemoryFile(PROJECT, PLACE, 'travel notes.md', signal, call);
    expect(calls).toEqual([
      ['GET', `/api/projects/${PROJECT}/memory/${PLACE}/travel%20notes.md`, undefined, signal],
    ]);
  });

  it('throws on a reply that breaks the file shape', async () => {
    const { call } = stub({ ...file, editable: true, read_only: ['busy'] });
    await expect(readMemoryFile(PROJECT, PLACE, 'MEMORY.md', undefined, call)).rejects.toThrow();
  });
});

describe('writeMemoryFile', () => {
  it('sends PUT with exactly the text and the expected hash, and no signal', async () => {
    const reply = { size: 3, mtime_ms: 2, sha256: 'b'.repeat(64) };
    const { call, calls } = stub(reply);
    const body = { text: 'new', expected_sha256: SHA };
    await expect(writeMemoryFile(PROJECT, PLACE, 'MEMORY.md', body, call)).resolves.toEqual(reply);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toEqual([
      'PUT',
      `/api/projects/${PROJECT}/memory/${PLACE}/MEMORY.md`,
      { text: 'new', expected_sha256: SHA },
    ]);
    expect(Object.keys(calls[0]![2] as object)).toEqual(['text', 'expected_sha256']);
  });

  it('sends only the two fields even when the caller holds more', async () => {
    const { call, calls } = stub({ size: 3, mtime_ms: 2, sha256: 'b'.repeat(64) });
    const body = { text: 'new', expected_sha256: SHA, extra: true } as never;
    await writeMemoryFile(PROJECT, PLACE, 'MEMORY.md', body, call);
    expect(calls[0]![2]).toEqual({ text: 'new', expected_sha256: SHA });
  });

  it('throws on a reply that does not parse', async () => {
    const { call } = stub({ size: 3 });
    await expect(
      writeMemoryFile(PROJECT, PLACE, 'MEMORY.md', { text: 'x', expected_sha256: SHA }, call),
    ).rejects.toThrow();
  });
});
