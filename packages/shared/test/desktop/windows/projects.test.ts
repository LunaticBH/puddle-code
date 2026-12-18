import { describe, expect, it } from 'vitest';
import {
  desktopProjectRevealSchema,
  desktopProjectRouteSchema,
  desktopWindowCommandSchema,
  desktopWindowRouteSchema,
  desktopWindowTransferCommandSchema,
  uiStateSnapshotSchema,
} from '../../../src/index.js';

const profileId = '0000000001';
const route = '/project/0000000002/session/00000000-0000-4000-8000-000000000001';

describe('the one-shot chat reveal on a desktop project route (memory and history M10d)', () => {
  it('parses a route without a reveal unchanged', () => {
    const request = { profileId, route };
    const parsed = desktopProjectRouteSchema.parse(request);
    expect(parsed).toEqual(request);
    expect('reveal' in parsed).toBe(false);
  });

  it('keeps a reveal', () => {
    const request = { profileId, route, reveal: { cursor: 'l20' } };
    expect(desktopProjectRouteSchema.parse(request)).toEqual(request);
    expect(desktopProjectRevealSchema.parse({ cursor: 'x'.repeat(1024) })).toEqual({
      cursor: 'x'.repeat(1024),
    });
  });

  it('refuses a cursor of 0 or 1,025 characters', () => {
    for (const cursor of ['', 'x'.repeat(1025)]) {
      expect(
        desktopProjectRouteSchema.safeParse({ profileId, route, reveal: { cursor } }).success,
      ).toBe(false);
      expect(desktopProjectRevealSchema.safeParse({ cursor }).success).toBe(false);
    }
  });

  it('keeps the reveal on a navigate-project command with an id', () => {
    const command = {
      id: 'command-1',
      kind: 'navigate-project',
      profileId,
      route,
      reveal: { cursor: 'l20' },
    };
    expect(desktopWindowCommandSchema.parse(command)).toEqual(command);
    const { reveal: _reveal, ...bare } = command;
    expect('reveal' in desktopWindowCommandSchema.parse(bare)).toBe(false);
  });

  it('never carries a reveal in a plan-project transfer command', () => {
    const command = {
      kind: 'plan-project',
      transferId: 'transfer-1',
      profileId,
      projectId: '0000000002',
      content: { snapshot: uiStateSnapshotSchema.parse({}), buffers: [], views: {} },
      route,
      reveal: { cursor: 'l20' },
    };
    const parsed = desktopWindowTransferCommandSchema.parse(command);
    expect('reveal' in parsed).toBe(false);
    expect(parsed).toMatchObject({ kind: 'plan-project', route });
  });

  it('leaves the window route itself as it was', () => {
    const accepted = ['/', '/project/0000000002', route, '/settings', '/settings/remote-sync'];
    const refused = [
      '',
      '/archive',
      '/conversation/claude-code/preview-ref',
      '/project/0000000002/session/x?reveal=l20',
      `${route}#l20`,
      '/project/00000000020',
      `/${'x'.repeat(256)}`,
    ];
    for (const path of accepted)
      expect(desktopWindowRouteSchema.safeParse(path).success).toBe(true);
    for (const path of refused)
      expect(desktopWindowRouteSchema.safeParse(path).success).toBe(false);
  });
});
