import { describe, expect, it, vi } from 'vitest';
import {
  fileResponseSchema,
  historySkillReportSchema,
  projectDetailSchema,
  transcriptPageSchema,
  treeResponseSchema,
  uiStateResponseSchema,
} from '@puddle/shared';
import { previewConversation } from '../../src/dev/preview/chat';
import { chatSession, files, profile, project, settings } from '../../src/dev/preview/data';
import { previewRequest } from '../../src/dev/preview/requests';

describe('standalone UI preview', () => {
  it('answers the history skill report from its own settings, with no account lines', async () => {
    const path = `/api/profiles/${profile.id}/history-skill`;
    try {
      expect(
        historySkillReportSchema.parse(await (await previewRequest('GET', path)).json()),
      ).toEqual({ enabled: true, shared: 'off', accounts: [], accounts_cut: false });
      await previewRequest('PATCH', `/api/profiles/${profile.id}/settings`, {
        historySkill: false,
      });
      expect(
        historySkillReportSchema.parse(await (await previewRequest('GET', path)).json()).enabled,
      ).toBe(false);
    } finally {
      settings.historySkill = true;
    }
  });

  it('provides a valid project, working set, nested tree and editable in-memory files', async () => {
    expect(
      projectDetailSchema.parse(
        await (await previewRequest('GET', `/api/projects/${project.id}`)).json(),
      ).project.id,
    ).toBe(project.id);
    uiStateResponseSchema.parse(
      await (await previewRequest('GET', `/api/profiles/${profile.id}/state`)).json(),
    );
    const tree = treeResponseSchema.parse(
      await (
        await previewRequest('GET', '/api/worktrees/preview/tree?path=packages/web/src')
      ).json(),
    );
    expect(tree.entries.map((entry) => entry.name)).toContain('App.tsx');
    const path = '/api/worktrees/preview/file?path=README.md';
    const before = fileResponseSchema.parse(await (await previewRequest('GET', path)).json());
    try {
      const saved = await (
        await previewRequest('PUT', path, { content: '# Edited sample' })
      ).json();
      const after = fileResponseSchema.parse(await (await previewRequest('GET', path)).json());
      expect(after.content).toBe('# Edited sample');
      expect(after.mtime_ms).toBe(saved.mtime_ms);
      expect(after.mtime_ms).toBeGreaterThan(before.mtime_ms);
    } finally {
      files.set('README.md', before.content!);
    }
  });

  it('serves the sample chat transcript in pages that cover it once each way', async () => {
    const path = `/api/sessions/${chatSession.id}/transcript`;
    const read = async (query: string) =>
      transcriptPageSchema.parse(await (await previewRequest('GET', `${path}${query}`)).json());
    const all = previewConversation.map((entry) => entry.id);

    const backward: string[] = [];
    let page = await read('?limit=7');
    expect(page.tail).not.toBeNull();
    backward.unshift(...page.entries.map((entry) => entry.id));
    while (page.older !== null) {
      page = await read(`?before=${page.older}&limit=7`);
      expect(page.tail).toBeNull();
      backward.unshift(...page.entries.map((entry) => entry.id));
    }
    expect(backward).toEqual(all);

    const forward: string[] = [];
    let cursor = previewConversation[0]!.cursor;
    for (let guard = 0; guard < 100; guard += 1) {
      page = await read(`?after=${cursor}&limit=9`);
      forward.push(...page.entries.map((entry) => entry.id));
      if (page.tail !== null) break;
      cursor = page.newer!;
    }
    expect(forward).toEqual(all);

    const other = await previewRequest('GET', `/api/sessions/${project.id}/transcript`);
    expect(other.status).toBe(404);
    expect((await other.json()).error.code).toBe('transcript_unsupported');
    expect((await previewRequest('GET', `${path}?around=x`)).status).toBe(400);
  });

  it('rejects host operations and unknown paths without network fallback', async () => {
    const network = vi.spyOn(globalThis, 'fetch');
    try {
      for (const [method, path] of [
        ['POST', '/api/sessions'],
        ['POST', '/frontend/updates'],
        ['PUT', '/api/worktrees/preview/file?path=/etc/passwd'],
        ['GET', '/api/not-a-fixture'],
      ]) {
        const response = await previewRequest(method!, path!, { content: 'blocked' });
        expect(response.status).toBe(501);
        expect((await response.json()).error.code).toBe('preview_unavailable');
      }
      expect(network).not.toHaveBeenCalled();
    } finally {
      network.mockRestore();
    }
  });
});
