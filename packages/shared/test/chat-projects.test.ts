import { expect, it } from 'vitest';
import {
  chatProjectsRootRefusal,
  createChatProjectRequestSchema,
  DEFAULT_CHAT_PROJECTS_ROOT,
  profileSettingsSchema,
  projectSchema,
} from '../src/index.js';

/**
 * Chat projects (fork protocol 65, roadmap chat-mode C30): an ordinary project
 * whose folder Puddle creates, marked `kind: 'chat'`.
 */
const project = {
  id: 'a1b2c3d4e5',
  profile_id: 'f1e2d3c4b5',
  repo_id: 1,
  name: 'Notes',
  abbrev: null,
  created_at: '2026-12-07T00:00:00.000Z',
  updated_at: '2026-12-07T00:00:00.000Z',
};

it('reads a project from an older daemon as a code project', () => {
  expect(projectSchema.parse(project).kind).toBe('code');
  expect(projectSchema.parse({ ...project, kind: 'chat' }).kind).toBe('chat');
  expect(projectSchema.safeParse({ ...project, kind: 'notes' }).success).toBe(false);
});

it('takes a name, an optional parent and the usual appearance, and nothing else', () => {
  const body = { profile_id: 'f1e2d3c4b5', name: 'Trip planning' };
  expect(createChatProjectRequestSchema.parse(body)).toEqual(body);
  const full = { ...body, parent: '~/chats', abbrev: 'TRIP', colour: 'gold' };
  expect(createChatProjectRequestSchema.parse(full)).toEqual(full);
  for (const bad of [
    { ...body, name: '' },
    { ...body, name: 'x'.repeat(101) },
    { ...body, name: 'two\nlines' },
    { ...body, name: 'bell\u0007' },
    { ...body, name: 'csi\u009b' },
    { ...body, parent: '' },
    { ...body, repo_id: 1 },
    { ...body, kind: 'chat' },
    { name: 'no profile' },
  ])
    expect(createChatProjectRequestSchema.safeParse(bad).success, JSON.stringify(bad)).toBe(false);
});

it('keeps the chat root as an optional profile setting with a home default', () => {
  expect(DEFAULT_CHAT_PROJECTS_ROOT).toBe('~/puddle-chats');
  expect(profileSettingsSchema.parse({}).chatProjectsRoot).toBeUndefined();
  const stored = profileSettingsSchema.parse({ chatProjectsRoot: '/srv/chats' });
  expect(stored.chatProjectsRoot).toBe('/srv/chats');
});

const ABSOLUTE = ['~', '~/puddle-chats', '/srv/chats', 'C:\\Users\\me\\chats', 'D:/chats'];

it('accepts only an absolute or home-relative chat root', () => {
  for (const ok of [...ABSOLUTE, '\\\\host\\share'])
    expect(chatProjectsRootRefusal(ok), ok).toBeNull();
  for (const bad of ['', 'chats', './chats', '../chats', '~other/chats', '-rf', 'C:chats'])
    expect(chatProjectsRootRefusal(bad), bad).toEqual(expect.any(String));
  expect(chatProjectsRootRefusal('/srv/\nchats')).toEqual(expect.any(String));
  expect(chatProjectsRootRefusal(`/${'a'.repeat(4096)}`)).toEqual(expect.any(String));
});
