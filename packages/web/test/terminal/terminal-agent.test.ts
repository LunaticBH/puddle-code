import { describe, expect, it } from 'vitest';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import type { Session } from '@puddle/shared';
import { terminalAgent } from '../../src/features/terminal/terminal-agent';

// The terminal reads one value from the whole session list (roadmap responsiveness L5): the
// agent type of its own session, or null when the stream is not an agent session. A change
// to any other session, such as a status patch, must not reach the terminal.
const session = (id: string, kind: 'agent' | 'terminal', agent_type: string | null) =>
  ({ id, kind, agent_type, status: 'running' }) as unknown as Session;

describe('the terminal agent selector (responsiveness L5)', () => {
  const list = [
    session('a', 'agent', 'claude-code'),
    session('b', 'terminal', null),
    session('c', 'agent', null),
  ];

  it('names the agent of its own session', () => {
    expect(terminalAgent('a')(list)).toBe('claude-code');
  });

  it('answers null for a terminal session or a stream with no session', () => {
    expect(terminalAgent('b')(list)).toBeNull();
    expect(terminalAgent('login-1')(list)).toBeNull();
  });

  it('keeps an agent session without a recorded agent apart from no agent', () => {
    expect(terminalAgent('c')(list)).toBe('');
  });

  it('does not notify the terminal when another session changes', async () => {
    const client = new QueryClient();
    client.setQueryData(['sessions', 'all'], list);
    const observer = new QueryObserver(client, {
      queryKey: ['sessions', 'all'],
      queryFn: () => list,
      staleTime: Infinity,
      select: terminalAgent('a'),
      // As useQuery tracks it: the terminal reads only `data`.
      notifyOnChangeProps: ['data'],
    });
    const seen: unknown[] = [];
    const unsubscribe = observer.subscribe((result) => seen.push(result.data));
    client.setQueryData<Session[]>(['sessions', 'all'], (old) =>
      old!.map((row) => (row.id === 'b' ? ({ ...row, status: 'exited' } as Session) : row)),
    );
    client.setQueryData<Session[]>(['sessions', 'all'], (old) => [
      ...old!,
      session('d', 'agent', 'codex'),
    ]);
    expect(seen).toEqual([]);
    client.setQueryData<Session[]>(['sessions', 'all'], (old) =>
      old!.map((row) => (row.id === 'a' ? ({ ...row, agent_type: 'codex' } as Session) : row)),
    );
    expect(seen).toEqual(['codex']);
    unsubscribe();
    client.clear();
  });
});
