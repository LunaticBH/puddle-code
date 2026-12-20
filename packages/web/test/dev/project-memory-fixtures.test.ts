import { afterEach, describe, expect, it } from 'vitest';
import {
  PROJECT_MEMORY_FEATURE,
  errorResponseSchema,
  projectMemoryFileReplySchema,
  projectMemoryListSchema,
  projectMemoryPlaceIdSchema,
  projectMemoryWriteReplySchema,
  type ProjectMemoryList,
} from '@puddle/shared';
import {
  PREVIEW_MEMORY_SCENARIOS,
  previewMemoryAnswer,
  previewMemoryVersion,
} from '../../src/dev/preview/project-memory';
import { previewRequest } from '../../src/dev/preview/requests';

/** Hooks the fixture installs on the global object, the page's window in a browser. */
const hooks = globalThis as unknown as {
  sessionStorage?: unknown;
  __previewMemoryLog?: string[];
  __previewMemoryChange?: (placeId: string, name: string, text: string) => void;
  __previewMemoryRead?: (kind: string | null) => void;
  __previewMemoryWrite?: (kind: string | null) => void;
};

/** Sets the scenario through a Map-backed `sessionStorage`, as a page would. */
function scenario(value: string | null) {
  if (value === null) {
    delete hooks.sessionStorage;
    return;
  }
  const map = new Map([['puddle-preview-memory', value]]);
  hooks.sessionStorage = { getItem: (key: string) => map.get(key) ?? null };
}

let next = 0x100;
/** A project id of its own per test, so one test's writes reach no other. */
const freshProject = () => (next++).toString(16).padStart(10, '0');

const url = (path: string) => new URL(path, 'http://preview');
const listPath = (project: string) => `/api/projects/${project}/memory`;
const filePath = (project: string, place: string, name: string) =>
  `/api/projects/${project}/memory/${encodeURIComponent(place)}/${encodeURIComponent(name)}`;

async function answer(method: string, path: string, body?: unknown): Promise<Response> {
  const reply = await previewMemoryAnswer(method, url(path), body);
  expect(reply).not.toBeNull();
  return reply!;
}

async function list(project: string): Promise<ProjectMemoryList> {
  return projectMemoryListSchema.parse(await (await answer('GET', listPath(project))).json());
}

async function expectError(reply: Response, status: number, code: string) {
  expect(reply.status).toBe(status);
  const body = errorResponseSchema.parse(await reply.json());
  expect(body.error.code).toBe(code);
  return body.error;
}

afterEach(() => {
  scenario(null);
  hooks.__previewMemoryRead?.(null);
  hooks.__previewMemoryWrite?.(null);
});

describe('the project memory preview fixture', () => {
  it('answers only the memory paths, and logs each request it answers', async () => {
    expect(await previewMemoryAnswer('GET', url('/api/projects/0000000002'), undefined)).toBeNull();
    expect(await previewMemoryAnswer('GET', url('/api/projects/zz/memory'), undefined)).toBeNull();
    expect(
      await previewMemoryAnswer('GET', url('/api/projects/0000000002/memory/a/b/c'), undefined),
    ).toBeNull();
    const project = freshProject();
    await answer('GET', listPath(project));
    expect(hooks.__previewMemoryLog?.at(-1)).toBe(`GET ${listPath(project)}`);
  });

  it('answers every list scenario in its shape, and list-broken in none', async () => {
    const lists = PREVIEW_MEMORY_SCENARIOS.filter((name) => !name.startsWith('list-'));
    expect(lists).toEqual(
      expect.arrayContaining([
        '',
        'empty',
        'empty-place',
        'no-agents',
        'unavailable-hashed',
        'unavailable-bare',
        'unavailable-no_main_worktree',
        'unavailable-git_failed',
        'unavailable-repository_missing',
        'cut',
        'shared-off',
        'two-agents',
        'old-host',
      ]),
    );
    for (const name of lists) {
      scenario(name);
      const reply = await list(freshProject());
      for (const agent of reply.agents)
        for (const place of agent.places)
          expect(projectMemoryPlaceIdSchema.safeParse(place.id).success, place.id).toBe(true);
    }
    scenario('list-broken');
    const broken = await answer('GET', listPath(freshProject()));
    expect(broken.status).toBe(200);
    expect(projectMemoryListSchema.safeParse(await broken.json()).success).toBe(false);
  });

  it('gives each list scenario its own shape', async () => {
    scenario('empty');
    expect((await list(freshProject())).agents).toEqual([
      { agent_type: 'claude-code', state: 'found', reason: null, places: [], refused: 0 },
    ]);
    scenario('empty-place');
    const [shared] = (await list(freshProject())).agents[0]!.places;
    expect(shared).toMatchObject({ kind: 'shared', files: [], not_shown: [], not_shown_more: 0 });
    scenario('no-agents');
    expect((await list(freshProject())).agents).toEqual([]);
    scenario('unavailable-bare');
    expect((await list(freshProject())).agents).toEqual([
      { agent_type: 'claude-code', state: 'unavailable', reason: 'bare', places: [], refused: 0 },
    ]);
    scenario('cut');
    const cut = (await list(freshProject())).agents[0]!.places[0]!;
    expect(cut.files).toHaveLength(256);
    expect(cut.files[0]!.name).toBe('topic-001.md');
    expect(cut.files.at(-1)!.name).toBe('topic-256.md');
    expect(cut).toMatchObject({ cut: true, not_shown_more: 7 });
    expect(cut.not_shown).toHaveLength(64);
    expect(cut.not_shown.every((entry) => entry.kind === 'link')).toBe(true);
    scenario('shared-off');
    const off = await list(freshProject());
    expect(off.shared_config).toBe(false);
    expect(off.agents[0]!.places[0]).toMatchObject({ kind: 'shared', named_by_puddle: false });
    scenario('two-agents');
    const two = await list(freshProject());
    expect(two.agents.map((agent) => agent.agent_type)).toEqual(['claude-code', 'fake-agent']);
    expect(two.agents[1]!.places).toHaveLength(1);
    expect(two.agents[1]!.places[0]).toMatchObject({ kind: 'store' });
    expect(two.agents[1]!.places[0]!.files.map((file) => file.name)).toEqual(['MEMORY.md']);
  });

  it('answers each failing list scenario as the host or the gateway would', async () => {
    const cases: Array<[string, number, string]> = [
      ['list-unavailable', 503, 'memory_unavailable'],
      ['list-gateway', 502, 'upstream_unavailable'],
      ['list-missing', 404, 'not_found'],
      ['list-refused', 403, 'profile_scope'],
    ];
    for (const [name, status, code] of cases) {
      scenario(name);
      await expectError(await answer('GET', listPath(freshProject())), status, code);
    }
    scenario('list-offline');
    await expect(
      previewMemoryAnswer('GET', url(listPath(freshProject())), undefined),
    ).rejects.toBeInstanceOf(TypeError);
  });

  it('holds the default template', async () => {
    const reply = await list(freshProject());
    expect(reply.shared_config).toBe(true);
    expect(reply.agents).toHaveLength(1);
    const [agent] = reply.agents;
    expect(agent).toMatchObject({ agent_type: 'claude-code', state: 'found', refused: 1 });
    const [shared, store, account] = agent!.places;
    expect(shared).toMatchObject({
      id: 'previewsharedplace0001',
      kind: 'shared',
      account_id: null,
      named_by_puddle: true,
      busy: false,
      path: '/preview/profiles/0000000001/shared/claude-code/memory/-preview-repo',
      not_shown: [
        { name: 'linked.md', kind: 'link' },
        { name: 'old', kind: 'folder' },
      ],
      not_shown_more: 2,
    });
    expect(shared!.files.map((file) => file.name)).toEqual([
      'MEMORY.md',
      '50% off + more #1.md',
      'big.md',
      'long.md',
      'notes.txt',
      'travel notes.md',
    ]);
    expect(store).toMatchObject({
      id: 'previewstoreplace00002',
      kind: 'store',
      busy: true,
      path: '/preview/profiles/0000000001/sessions/claude-code/-preview-repo/memory',
    });
    expect(store!.files.map((file) => file.name)).toEqual(['MEMORY.md']);
    expect(account).toMatchObject({
      id: 'previewaccountplace003',
      kind: 'account',
      account_id: 1,
      busy: false,
      path: '/preview/profiles/0000000001/accounts/claude-code/work/projects/-preview-repo/memory',
    });
    expect(account!.files.map((file) => file.name)).toEqual([
      '<img src=x onerror=alert(1)>.md',
      'bom.md',
      'crlf.md',
      'latin1.md',
    ]);
  });

  it('answers every file read of the default template in the file shape', async () => {
    const project = freshProject();
    const reply = await list(project);
    let read = 0;
    for (const place of reply.agents[0]!.places)
      for (const name of [
        ...place.files.map((f) => f.name),
        ...place.not_shown.map((n) => n.name),
      ]) {
        const file = await answer('GET', filePath(project, place.id, name));
        expect(file.status, name).toBe(200);
        const parsed = projectMemoryFileReplySchema.parse(await file.json());
        expect(parsed.name).toBe(name);
        expect(parsed.place).toBe(place.id);
        read += 1;
      }
    expect(read).toBe(13);
  });

  it('reads each file as its kind', async () => {
    const project = freshProject();
    const read = async (place: string, name: string) =>
      projectMemoryFileReplySchema.parse(
        await (await answer('GET', filePath(project, place, name))).json(),
      );
    const memory = await read('previewsharedplace0001', 'MEMORY.md');
    expect(memory).toMatchObject({
      text: '# Memory\n\n- The reading list favours short novels.\n',
      editable: true,
      read_only: [],
    });
    expect(memory.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(await read('previewsharedplace0001', 'travel notes.md')).toMatchObject({
      editable: true,
    });
    expect(await read('previewsharedplace0001', '50% off + more #1.md')).toMatchObject({
      editable: true,
    });
    const long = await read('previewsharedplace0001', 'long.md');
    expect(long.size).toBe(200 * 1024);
    expect(long.editable).toBe(true);
    expect(await read('previewsharedplace0001', 'big.md')).toMatchObject({
      size: 307_200,
      shown_bytes: 262_144,
      sha256: null,
      read_only: ['cut'],
      editable: false,
    });
    expect(await read('previewsharedplace0001', 'notes.txt')).toMatchObject({
      text: null,
      read_only: ['not_md'],
    });
    expect(await read('previewsharedplace0001', 'linked.md')).toMatchObject({
      text: null,
      read_only: ['link'],
    });
    expect(await read('previewsharedplace0001', 'old')).toMatchObject({ read_only: ['not_file'] });
    const busy = await read('previewstoreplace00002', 'MEMORY.md');
    expect(busy).toMatchObject({ read_only: ['busy'], editable: false });
    expect(busy.text).not.toBeNull();
    expect(busy.sha256).not.toBeNull();
    expect(await read('previewaccountplace003', 'crlf.md')).toMatchObject({ read_only: ['cr'] });
    const bom = await read('previewaccountplace003', 'bom.md');
    expect(bom.read_only).toEqual(['bom']);
    expect(bom.text!.startsWith('﻿')).toBe(true);
    expect(await read('previewaccountplace003', 'latin1.md')).toMatchObject({
      text: null,
      read_only: ['not_utf8'],
    });
    expect(await read('previewaccountplace003', '<img src=x onerror=alert(1)>.md')).toMatchObject({
      editable: true,
    });
  });

  it('answers an unknown place or file with 404', async () => {
    const project = freshProject();
    await expectError(
      await answer('GET', filePath(project, 'previewsharedplace0001', 'nope.md')),
      404,
      'not_found',
    );
    await expectError(
      await answer('GET', filePath(project, 'nosuchplace00000000000', 'MEMORY.md')),
      404,
      'not_found',
    );
  });

  it('answers a stale write with memory_changed and a good one with a new hash', async () => {
    const project = freshProject();
    const path = filePath(project, 'previewsharedplace0001', 'travel notes.md');
    const before = projectMemoryFileReplySchema.parse(await (await answer('GET', path)).json());
    await expectError(
      await answer('PUT', path, { text: 'stale\n', expected_sha256: 'f'.repeat(64) }),
      409,
      'memory_changed',
    );
    const saved = await answer('PUT', path, { text: 'new\n', expected_sha256: before.sha256 });
    expect(saved.status).toBe(200);
    const reply = projectMemoryWriteReplySchema.parse(await saved.json());
    expect(reply.sha256).not.toBe(before.sha256);
    expect(reply.size).toBe(4);
    const after = projectMemoryFileReplySchema.parse(await (await answer('GET', path)).json());
    expect(after).toMatchObject({ text: 'new\n', sha256: reply.sha256 });
    const listed = (await list(project)).agents[0]!.places[0]!.files.find(
      (file) => file.name === 'travel notes.md',
    );
    expect(listed!.size).toBe(4);
  });

  it('refuses a write to a busy place, a read-only file and a body out of shape', async () => {
    const project = freshProject();
    const sha = 'f'.repeat(64);
    const busy = await expectError(
      await answer('PUT', filePath(project, 'previewstoreplace00002', 'MEMORY.md'), {
        text: 'x',
        expected_sha256: sha,
      }),
      409,
      'memory_busy',
    );
    expect(busy.details).toEqual({ cause: 'live' });
    const readOnly = await expectError(
      await answer('PUT', filePath(project, 'previewaccountplace003', 'crlf.md'), {
        text: 'x',
        expected_sha256: sha,
      }),
      409,
      'memory_read_only',
    );
    expect(readOnly.details).toEqual({ reasons: ['cr'] });
    await expectError(
      await answer('PUT', filePath(project, 'previewsharedplace0001', 'MEMORY.md'), {
        text: 'a\rb',
        expected_sha256: sha,
      }),
      400,
      'invalid_request',
    );
  });

  it('changes a file as Claude would through the change hook', async () => {
    const project = freshProject();
    const path = filePath(project, 'previewsharedplace0001', 'MEMORY.md');
    const before = projectMemoryFileReplySchema.parse(await (await answer('GET', path)).json());
    hooks.__previewMemoryChange!('previewsharedplace0001', 'MEMORY.md', 'Claude wrote this.\n');
    const after = projectMemoryFileReplySchema.parse(await (await answer('GET', path)).json());
    expect(after.text).toBe('Claude wrote this.\n');
    expect(after.sha256).not.toBe(before.sha256);
  });

  it('answers every read fault in its shape until it is cleared', async () => {
    const project = freshProject();
    const path = filePath(project, 'previewsharedplace0001', 'MEMORY.md');
    const cases: Array<[string, number, string, Record<string, unknown> | undefined]> = [
      ['unavailable', 503, 'memory_unavailable', undefined],
      ['gateway', 502, 'upstream_unavailable', undefined],
      ['gone', 404, 'not_found', undefined],
      ['gone-cut', 404, 'not_found', { cut: true }],
    ];
    for (const [kind, status, code, details] of cases) {
      hooks.__previewMemoryRead!(kind);
      const error = await expectError(await answer('GET', path), status, code);
      expect(error.details).toEqual(details);
    }
    hooks.__previewMemoryRead!('offline');
    await expect(previewMemoryAnswer('GET', url(path), undefined)).rejects.toBeInstanceOf(
      TypeError,
    );
    hooks.__previewMemoryRead!('broken');
    const broken = await answer('GET', path);
    expect(projectMemoryFileReplySchema.safeParse(await broken.json()).success).toBe(false);
    hooks.__previewMemoryRead!(null);
    expect((await answer('GET', path)).status).toBe(200);
  });

  it('answers every write fault in its shape, and saved-offline applies then throws', async () => {
    const project = freshProject();
    const path = filePath(project, 'previewsharedplace0001', 'MEMORY.md');
    const read = async () =>
      projectMemoryFileReplySchema.parse(await (await answer('GET', path)).json());
    const body = async () => ({ text: 'mine\n', expected_sha256: (await read()).sha256 });
    const cases: Array<[string, number, string, Record<string, unknown> | undefined]> = [
      ['busy-live', 409, 'memory_busy', { cause: 'live' }],
      ['busy-file', 409, 'memory_busy', { cause: 'file_in_use' }],
      ['read-only', 409, 'memory_read_only', { reasons: ['cut'] }],
      ['gone', 404, 'not_found', undefined],
      ['gone-cut', 404, 'not_found', { cut: true }],
      ['no-room', 507, 'storage_full', undefined],
      ['unavailable', 503, 'memory_unavailable', undefined],
      ['gateway', 502, 'upstream_unavailable', undefined],
      ['refused', 413, 'invalid_request', undefined],
    ];
    for (const [kind, status, code, details] of cases) {
      hooks.__previewMemoryWrite!(kind);
      const error = await expectError(await answer('PUT', path, await body()), status, code);
      expect(error.details).toEqual(details);
    }
    expect((await read()).text).toBe('# Memory\n\n- The reading list favours short novels.\n');
    hooks.__previewMemoryWrite!('offline');
    await expect(previewMemoryAnswer('PUT', url(path), await body())).rejects.toBeInstanceOf(
      TypeError,
    );
    expect((await read()).text).not.toBe('mine\n');
    hooks.__previewMemoryWrite!('saved-offline');
    await expect(previewMemoryAnswer('PUT', url(path), await body())).rejects.toBeInstanceOf(
      TypeError,
    );
    hooks.__previewMemoryWrite!(null);
    expect((await read()).text).toBe('mine\n');
  });

  it('answers the old-host version one minor below the feature, and nothing otherwise', async () => {
    expect(previewMemoryVersion()).toBeNull();
    scenario('old-host');
    const version = await previewMemoryVersion()!.json();
    expect(version.protocol).toEqual({
      major: PROJECT_MEMORY_FEATURE.major,
      minor: PROJECT_MEMORY_FEATURE.minor - 1,
    });
  });

  it('is reached through the preview request chain, the version included', async () => {
    const project = freshProject();
    const reply = await previewRequest('GET', listPath(project));
    expect(projectMemoryListSchema.safeParse(await reply.json()).success).toBe(true);
    scenario('old-host');
    const version = await (await previewRequest('GET', '/api/version')).json();
    expect(version.protocol.minor).toBe(PROJECT_MEMORY_FEATURE.minor - 1);
  });
});
