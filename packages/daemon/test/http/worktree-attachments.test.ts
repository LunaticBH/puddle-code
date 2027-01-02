import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { join, resolve } from 'node:path';
import { Hono } from 'hono';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { pasteImageResponseSchema, uploadResponseSchema } from '@puddle/shared';
import { worktreeRoutes } from '../../src/http/routes/worktrees/worktrees.js';
import { uploadAttachments } from '../../src/http/routes/worktrees/files/upload.js';
import { ApiError } from '../../src/http/errors.js';
import { fixture, waitFor, type Fixture } from '../helpers/daemon-fixtures.js';
import { sh } from '../helpers/git-fixtures.js';

/**
 * Attachments (fork protocol 62, roadmap chat-mode C26): the existing upload and
 * paste routes gain an `uploads` destination. Files land in the worktree's own
 * `uploads/` under sanitised names, never overwrite anything, and the folder
 * is git-excluded once unless the repository tracks files there.
 */
const PNG_BYTES = Buffer.from(
  '89504e470d0a1a0a0000000d4948445200000001000000010806000000' +
    '1f15c4890000000a49444154789c63000100000500010d0a2db40000000049454e44ae426082',
  'hex',
);
const NIL = '00000000-0000-0000-0000-000000000000';

let fx: Fixture;
let sessionId: string;
let worktree: string;
let app: Hono;

beforeAll(async () => {
  fx = fixture();
  const session = await fx.service.create({
    project_id: fx.ids.project,
    account_id: fx.ids.account,
    title: 'attachment target',
  });
  sessionId = session.id;
  await waitFor(() => fx.service.get(sessionId).status !== 'starting');
  worktree = fx.service.get(sessionId).worktree_path;
  app = new Hono();
  app.onError((err, c) =>
    err instanceof ApiError
      ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
      : c.json({ error: { code: 'internal', message: String(err) } }, 500),
  );
  app.route(
    '/api/worktrees',
    worktreeRoutes({
      sessions: fx.stores.sessions,
      repos: fx.stores.repos,
      worktrees: fx.worktrees,
    }),
  );
});

afterAll(async () => {
  await fx.service.kill(sessionId).catch(() => undefined);
});

beforeEach(() => {
  rmSync(join(worktree, 'uploads'), { recursive: true, force: true });
});

function form(...files: Array<[string, string | Buffer]>): FormData {
  const body = new FormData();
  files.forEach(([name, content], index) => body.append(`f${index}`, new File([content], name)));
  return body;
}

function upload(body: FormData, query = 'destination=uploads', sid = sessionId) {
  return app.request(`/api/worktrees/${sid}/upload?${query}`, { method: 'POST', body });
}

function paste(body: unknown, sid = sessionId, query = '') {
  return app.request(`/api/worktrees/${sid}/paste${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function errorCode(response: Response): Promise<string> {
  return ((await response.json()) as { error: { code: string } }).error.code;
}

const uploads = () => readdirSync(join(worktree, 'uploads')).sort();

describe('POST /api/worktrees/:sid/upload?destination=uploads', () => {
  it('creates uploads/ on the first upload and never overwrites a same-named file', async () => {
    expect(existsSync(join(worktree, 'uploads'))).toBe(false);
    const first = await upload(form(['report.pdf', 'first']));
    expect(first.status).toBe(201);
    expect(uploadResponseSchema.parse(await first.json())).toEqual({
      files: [{ path: 'uploads/report.pdf', size: 5 }],
      uploads_tracked: false,
    });
    const second = await upload(form(['report.pdf', 'second'], ['report.pdf', 'third!']));
    expect(second.status).toBe(201);
    expect(uploadResponseSchema.parse(await second.json()).files).toEqual([
      { path: 'uploads/report-2.pdf', size: 6 },
      { path: 'uploads/report-3.pdf', size: 6 },
    ]);
    expect(readFileSync(join(worktree, 'uploads', 'report.pdf'), 'utf8')).toBe('first');
    expect(readFileSync(join(worktree, 'uploads', 'report-2.pdf'), 'utf8')).toBe('second');
    expect(readFileSync(join(worktree, 'uploads', 'report-3.pdf'), 'utf8')).toBe('third!');
  });

  it('gives concurrent uploads of one name distinct files', async () => {
    const replies = await Promise.all(
      ['a', 'b', 'c'].map((content) => upload(form(['notes.txt', content]))),
    );
    const paths = await Promise.all(
      replies.map(async (reply) => uploadResponseSchema.parse(await reply.json()).files[0]!.path),
    );
    expect(new Set(paths).size).toBe(3);
    expect(uploads()).toEqual(['notes-2.txt', 'notes-3.txt', 'notes.txt']);
    expect(
      uploads()
        .map((name) => readFileSync(join(worktree, 'uploads', name), 'utf8'))
        .sort(),
    ).toEqual(['a', 'b', 'c']);
  });

  it('sanitises names: path parts, reserved names, odd characters, dots and length', async () => {
    const long = `${'é'.repeat(100)}.pdf`;
    const reply = await upload(
      form(
        ['../../etc/passwd', 'p'],
        ['folder\\inner\\deep.txt', 'd'],
        ['CON.txt', 'c'],
        ['nul', 'n'],
        ['a:b.txt', 'a'],
        ['what?*<>|%.md', 'w'],
        ['.env', 'e'],
        ['trailing. . ', 't'],
        ['...', 'x'],
        [long, 'l'],
        ['写真 1.png', 'u'],
      ),
    );
    expect(reply.status).toBe(201);
    const paths = uploadResponseSchema.parse(await reply.json()).files.map((file) => file.path);
    const cut = `uploads/${'é'.repeat(58)}.pdf`;
    expect(paths).toEqual([
      'uploads/passwd',
      'uploads/deep.txt',
      'uploads/CON_.txt',
      'uploads/nul_',
      'uploads/a_b.txt',
      'uploads/what______.md',
      'uploads/env',
      'uploads/trailing',
      'uploads/file',
      cut,
      'uploads/写真 1.png',
    ]);
    expect(Buffer.byteLength(cut.slice('uploads/'.length))).toBeLessThanOrEqual(120);
    expect(existsSync(join(worktree, 'etc'))).toBe(false);
    expect(readFileSync(join(worktree, 'uploads', 'passwd'), 'utf8')).toBe('p');
  });

  it('keeps a numbered name within the byte limit', async () => {
    const long = `${'r'.repeat(116)}.pdf`;
    await upload(form([long, 'one']));
    const reply = await upload(form([long, 'two']));
    const [file] = uploadResponseSchema.parse(await reply.json()).files;
    expect(file!.path).toBe(`uploads/${'r'.repeat(114)}-2.pdf`);
  });

  it('refuses a linked or non-directory uploads with 409 and writes nothing', async () => {
    const outside = join(worktree, 'elsewhere');
    mkdirSync(outside, { recursive: true });
    symlinkSync(outside, join(worktree, 'uploads'));
    try {
      const linked = await upload(form(['report.pdf', 'x']));
      expect(linked.status).toBe(409);
      expect(await errorCode(linked)).toBe('uploads_not_a_directory');
      const pasted = await paste({
        mime: 'image/png',
        data: PNG_BYTES.toString('base64'),
        destination: 'uploads',
      });
      expect(pasted.status).toBe(409);
      expect(await errorCode(pasted)).toBe('uploads_not_a_directory');
      expect(readdirSync(outside)).toEqual([]);
    } finally {
      rmSync(join(worktree, 'uploads'));
      rmSync(outside, { recursive: true });
    }
    writeFileSync(join(worktree, 'uploads'), 'a file');
    try {
      const file = await upload(form(['report.pdf', 'x']));
      expect(file.status).toBe(409);
      expect(await errorCode(file)).toBe('uploads_not_a_directory');
      expect(readFileSync(join(worktree, 'uploads'), 'utf8')).toBe('a file');
    } finally {
      rmSync(join(worktree, 'uploads'));
    }
  });

  it('413s a request over 128 MiB or with more than 20 files, writing nothing', async () => {
    const large = await app.request(`/api/worktrees/${sessionId}/upload?destination=uploads`, {
      method: 'POST',
      headers: {
        'content-length': String(128 * 1024 * 1024 + 1),
        'content-type': 'multipart/form-data; boundary=x',
      },
      body: new Uint8Array(0),
    });
    expect(large.status).toBe(413);
    expect(await errorCode(large)).toBe('upload_too_large');
    const many = await upload(
      form(...Array.from({ length: 21 }, (_, i): [string, string] => [`${i}.txt`, 'x'])),
    );
    expect(many.status).toBe(413);
    expect(await errorCode(many)).toBe('upload_too_many_files');
    expect(existsSync(join(worktree, 'uploads'))).toBe(false);
    const twenty = await upload(
      form(...Array.from({ length: 20 }, (_, i): [string, string] => [`${i}.txt`, 'x'])),
    );
    expect(twenty.status).toBe(201);
    expect(uploads()).toHaveLength(20);
  });

  it('refuses destination together with dir or root, an unknown value and a directory target', async () => {
    const root = encodeURIComponent(worktree);
    for (const [query, sid] of [
      ['destination=uploads&dir=uploads', sessionId],
      [`destination=uploads&root=${root}`, sessionId],
      ['destination=uploads&dir=', sessionId],
      ['destination=pastes', sessionId],
      ['destination=Uploads', sessionId],
      ['destination=', sessionId],
      ['destination=uploads&destination=uploads', sessionId],
      [`destination=uploads&root=${root}`, NIL],
    ] as const) {
      const reply = await upload(form(['report.pdf', 'x']), query, sid);
      expect(reply.status, query).toBe(400);
    }
    const pasted = await paste(
      { mime: 'image/png', data: PNG_BYTES.toString('base64'), destination: 'uploads' },
      NIL,
      `?root=${root}`,
    );
    expect(pasted.status).toBe(400);
    expect(existsSync(join(worktree, 'uploads'))).toBe(false);
  });

  it('keeps uploads/ out of git status in a code project', async () => {
    await upload(form(['report.pdf', 'x']));
    expect(sh(worktree, 'status', '--porcelain', '--', 'uploads')).toBe('');
    const common = resolve(worktree, sh(worktree, 'rev-parse', '--git-common-dir'));
    const lines = readFileSync(join(common, 'info', 'exclude'), 'utf8').split('\n');
    expect(lines.filter((line) => line === '/uploads/')).toHaveLength(1);
  });
});

describe('POST /api/worktrees/:sid/paste with destination', () => {
  it('writes an image into uploads/ when asked and into .puddle/pastes/ by default', async () => {
    const data = PNG_BYTES.toString('base64');
    const reply = await paste({ mime: 'image/png', data, destination: 'uploads' });
    expect(reply.status).toBe(201);
    const body = pasteImageResponseSchema.parse(await reply.json());
    expect(body.path).toMatch(/^uploads\/image-\d{8}T\d{6}-[0-9a-f]{6}\.png$/);
    expect(body.uploads_tracked).toBe(false);
    expect(readFileSync(join(worktree, body.path)).equals(PNG_BYTES)).toBe(true);
    for (const extra of [{}, { destination: 'pastes' }]) {
      const plain = await paste({ mime: 'image/png', data, ...extra });
      const result = pasteImageResponseSchema.parse(await plain.json());
      expect(result.path).toMatch(/^\.puddle\/pastes\/paste-/);
      expect(result).not.toHaveProperty('uploads_tracked');
    }
    expect(uploads()).toHaveLength(1);
  });
});

/** Replace `uploads` with a link to `outside`, as an agent in the worktree could. */
function swapForLink(outside: string): void {
  mkdirSync(outside, { recursive: true });
  rmSync(join(worktree, 'uploads'), { recursive: true, force: true });
  symlinkSync(outside, join(worktree, 'uploads'));
}

describe('a link swapped in while the Git lock is awaited', () => {
  const outside = () => join(worktree, 'swapped-target');

  beforeEach(() => {
    rmSync(outside(), { recursive: true, force: true });
  });

  it('refuses an upload and writes nothing through the link', async () => {
    mkdirSync(join(worktree, 'uploads'));
    const request = new Request('http://localhost/upload', {
      method: 'POST',
      body: form(['report.pdf', 'x']),
    });
    try {
      await expect(
        uploadAttachments(request, worktree, { prepare: async () => swapForLink(outside()) }),
      ).rejects.toMatchObject({ status: 409, code: 'uploads_not_a_directory' });
      expect(readdirSync(outside())).toEqual([]);
    } finally {
      rmSync(join(worktree, 'uploads'), { force: true });
    }
  });

  it('refuses an image paste and writes nothing through the link', async () => {
    const swapping = new Hono();
    swapping.onError((err, c) =>
      err instanceof ApiError
        ? c.json({ error: { code: err.code, message: err.message } }, err.status as 400)
        : c.json({ error: { code: 'internal', message: String(err) } }, 500),
    );
    swapping.route(
      '/api/worktrees',
      worktreeRoutes({
        sessions: fx.stores.sessions,
        repos: fx.stores.repos,
        worktrees: {
          runGitMutation: fx.worktrees.runGitMutation.bind(fx.worktrees),
          excludeUploadsDir: async () => {
            swapForLink(outside());
            return { tracked: false };
          },
        },
      }),
    );
    try {
      const reply = await swapping.request(`/api/worktrees/${sessionId}/paste`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          mime: 'image/png',
          data: PNG_BYTES.toString('base64'),
          destination: 'uploads',
        }),
      });
      expect(reply.status).toBe(409);
      expect(await errorCode(reply)).toBe('uploads_not_a_directory');
      expect(readdirSync(outside())).toEqual([]);
    } finally {
      rmSync(join(worktree, 'uploads'), { force: true });
    }
  });
});

describe('a request that fails partway', () => {
  it('removes the files it already wrote when a later one fails', async () => {
    // Every numbered name for b.txt is taken, so the last file is 409.
    mkdirSync(join(worktree, 'uploads'));
    writeFileSync(join(worktree, 'uploads', 'b.txt'), 'taken');
    for (let n = 2; n <= 1000; n++) writeFileSync(join(worktree, 'uploads', `b-${n}.txt`), 'taken');
    const before = uploads();
    const reply = await upload(form(['a.txt', 'first'], ['c.txt', 'second'], ['b.txt', 'third']));
    expect(reply.status).toBe(409);
    expect(await errorCode(reply)).toBe('upload_name_taken');
    expect(uploads()).toEqual(before);
    expect(readFileSync(join(worktree, 'uploads', 'b.txt'), 'utf8')).toBe('taken');
  });
});

describe('uploadAttachments limits', () => {
  it('413s a file over the per-file cap and writes none of the request', async () => {
    const request = new Request('http://localhost/upload', {
      method: 'POST',
      body: form(['small.txt', 'ok'], ['big.bin', Buffer.alloc(33)]),
    });
    let prepared = false;
    await expect(
      uploadAttachments(request, worktree, {
        limits: { fileBytes: 32 },
        prepare: async () => {
          prepared = true;
        },
      }),
    ).rejects.toMatchObject({ status: 413, code: 'upload_too_large' });
    expect(prepared).toBe(false);
    expect(existsSync(join(worktree, 'uploads'))).toBe(false);
  });
});
