import { expect, it } from 'vitest';
import { permittedRequest } from '../src/policy.js';

/**
 * Attachments (fork protocol 62, roadmap chat-mode C26) are local/SSH only until
 * the reviewed remote package C33. The paste schema gained an optional
 * `destination`, so a strict parse alone would now accept it: the connector
 * refuses any remote paste body that carries the key, even with the default
 * value, and the multipart upload route stays outside the remote table.
 */
const session = crypto.randomUUID();
const image = { mime: 'image/png', data: 'aGVsbG8=' };
const request = (method: 'GET' | 'POST', path: string, body?: unknown) =>
  permittedRequest({
    t: 'request',
    id: crypto.randomUUID(),
    method,
    path,
    ...(body !== undefined ? { body } : {}),
  });

it('refuses a remote paste body that names any destination', () => {
  const path = `/api/worktrees/${session}/paste`;
  expect(JSON.parse(request('POST', path, image).body!)).toEqual(image);
  for (const destination of ['uploads', 'pastes', undefined, null, ''])
    expect(() => request('POST', path, { ...image, destination }), String(destination)).toThrow();
});

it('keeps multipart uploads denied, with or without the uploads destination', () => {
  for (const path of [
    `/api/worktrees/${session}/upload`,
    `/api/worktrees/${session}/upload?destination=uploads`,
    `/api/worktrees/${session}/upload?dir=uploads`,
  ])
    expect(() => request('POST', path, image), path).toThrow();
  // The connector's own staged image route still builds a body without a destination.
  expect(
    request('POST', `/api/worktrees/${session}/paste-upload`, {
      action: 'start',
      upload: crypto.randomUUID(),
      mime: 'image/png',
      size: 5,
    }).upload,
  ).toMatchObject({ action: 'start' });
  expect(() =>
    request('POST', `/api/worktrees/${session}/paste-upload`, {
      action: 'start',
      upload: crypto.randomUUID(),
      mime: 'image/png',
      size: 5,
      destination: 'uploads',
    }),
  ).toThrow();
});
