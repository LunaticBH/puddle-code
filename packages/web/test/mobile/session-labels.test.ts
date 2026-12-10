import { describe, expect, it } from 'vitest';
import {
  phoneSessionDescription,
  phoneSessionOption,
} from '../../src/features/mobile/session-labels';

/** K5 review: the phone reads the status a session shows during a switch. */
describe('phone session labels', () => {
  const row = {
    id: 'abcdef12-3456-7890-abcd-ef1234567890',
    title: 'Fix the parser',
    agent_title: null,
    osc_title: null,
    agent_type: 'claude-code' as const,
  };

  it('keep the held status while the session moves to another account', () => {
    const switching = {
      ...row,
      status: 'exited' as const,
      account_switching: 'waiting_input' as const,
    };
    expect(phoneSessionOption(switching)).toBe('Fix the parser · waiting_input');
    expect(phoneSessionDescription(switching)).toBe('waiting input · claude-code');
    const starting = { ...switching, status: 'starting' as const };
    expect(phoneSessionOption(starting)).toBe('Fix the parser · waiting_input');
    expect(phoneSessionDescription(starting)).toBe('waiting input · claude-code');
  });

  it('read the session status otherwise, as before', () => {
    expect(phoneSessionOption({ ...row, status: 'running' })).toBe('Fix the parser · running');
    expect(
      phoneSessionDescription({ ...row, title: null, agent_type: null, status: 'waiting_input' }),
    ).toBe('waiting input · terminal');
    expect(phoneSessionOption({ ...row, title: null, status: 'exited' })).toBe('abcdef12 · exited');
  });
});
