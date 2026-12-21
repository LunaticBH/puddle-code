import { describe, expect, it } from 'vitest';
import {
  cleanupHelp,
  cleanupOptions,
} from '../../src/features/huddle/inspector/settings/cleanup-policy';

describe('owned agent cleanup choices', () => {
  it('offers the two editable policies for an ordinary graph', () => {
    for (const saved of ['stop-owned', 'retain-owned'] as const)
      expect(cleanupOptions(saved)).toEqual([
        { value: 'stop-owned', label: 'Stop owned agents' },
        { value: 'retain-owned', label: 'Keep owned agents' },
      ]);
  });

  it('shows a source-set stop-completed policy as a disabled option, never an empty field', () => {
    const options = cleanupOptions('stop-completed');
    expect(options).toContainEqual({
      value: 'stop-completed',
      label: 'Stop agents of finished runs · set in source',
      disabled: true,
    });
    expect(options.filter((option) => !option.disabled).map((option) => option.value)).toEqual([
      'stop-owned',
      'retain-owned',
    ]);
  });

  it('describes when each policy acts', () => {
    expect(cleanupHelp('stop-owned')).toMatch(/^On interruption, Stop or execution failure/);
    expect(cleanupHelp('retain-owned')).toMatch(/^On interruption, Stop or execution failure/);
    const completed = cleanupHelp('stop-completed');
    expect(completed).toMatch(/completed run/);
    expect(completed).not.toMatch(/^On interruption/);
    expect(completed).toMatch(/failed, interrupted or stopped run keeps/i);
  });
});
