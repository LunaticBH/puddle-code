import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  HUDDLE_RUNTIME_CAPABILITIES,
  PROTOCOL_VERSION,
  huddleOwnerRequestSchema,
  supportsApplicationFeature,
  supportsHuddleRuntime,
} from '../../src/index.js';

describe('quiet owner paging (28.102)', () => {
  it('declares the application minor that names the capability', () => {
    // 28.102 named it. A later minor keeps it.
    expect(supportsApplicationFeature(PROTOCOL_VERSION, { major: 28, minor: 102 })).toBe(true);
  });

  it('advertises quietPaging 1 and keeps older owners supported', () => {
    expect(HUDDLE_RUNTIME_CAPABILITIES.quietPaging).toBe(1);
    expect(supportsHuddleRuntime(HUDDLE_RUNTIME_CAPABILITIES)).toBe(true);
    const { quietPaging: _, ...older } = HUDDLE_RUNTIME_CAPABILITIES;
    expect(supportsHuddleRuntime(older)).toBe(true);
    expect(supportsHuddleRuntime({ ...HUDDLE_RUNTIME_CAPABILITIES, quietPaging: 2 })).toBe(false);
  });

  it('accepts an optional unsettled flag on the three operation pages only', () => {
    for (const t of ['operation-page', 'spawn-page', 'lifecycle-page'] as const) {
      const base = { t, id: randomUUID(), sequence: 1, after: 0 };
      expect(huddleOwnerRequestSchema.safeParse(base).success).toBe(true);
      expect(huddleOwnerRequestSchema.safeParse({ ...base, unsettled: true }).success).toBe(true);
      // Absent means the full page, so `false` is never sent and is refused.
      expect(huddleOwnerRequestSchema.safeParse({ ...base, unsettled: false }).success).toBe(false);
    }
    expect(
      huddleOwnerRequestSchema.safeParse({
        t: 'records',
        id: randomUUID(),
        sequence: 1,
        collection: 'operations',
        after: 0,
        unsettled: true,
      }).success,
    ).toBe(false);
  });
});
