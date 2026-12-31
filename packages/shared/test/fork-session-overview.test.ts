import { describe, expect, it } from 'vitest';
import {
  compactSessions,
  expandSessions,
  FORK_OVERVIEW_KEYS,
  mergeForkColumns,
  sessionOverviewSchema,
  sessionSchema,
  withForkColumns,
  type Session,
} from '../src/index.js';

// The fork's own session fields beside upstream's list overview (application 28.120).
const base = sessionSchema.parse({
  id: '00000000-0000-4000-8000-000000000001',
  project_id: '0123456789',
  account_id: 1,
  worktree_path: '/w',
  base_branch: 'main',
  branch: 'main',
  separate_branch: false,
  kind: 'agent',
  agent_type: 'claude-code',
  agent_session_ref: 'ref-1',
  title: null,
  status: 'waiting_input',
  skip_permissions: false,
  created_at: '2026-12-10T10:00:00.000Z',
  updated_at: '2026-12-10T10:00:00.000Z',
  last_activity_at: null,
});

const prompt = {
  id: '22222222-2222-4222-8222-222222222222',
  opened_at: '2026-12-07T10:00:00.000Z',
  kind: 'permission' as const,
  tool_name: 'Bash',
  preview: { tool: 'Bash', command: 'npm test' },
};

const sessions: Session[] = [
  {
    ...base,
    pending_prompt: prompt,
    agent_model: 'opus',
    agent_effort: 'high',
    limit_reached_at: '2026-12-10T11:00:00.000Z',
    account_switching: 'running',
  },
  {
    ...base,
    id: '00000000-0000-4000-8000-000000000002',
    agent_session_ref: 'ref-2',
    pending_prompt: null,
    peer_control: false,
    peer: {
      caller_session_id: '00000000-0000-4000-8000-000000000001',
      root_session_id: '00000000-0000-4000-8000-000000000001',
      depth: 1,
      pattern: 'delegate',
      access: 'write',
      lifetime: 'caller',
      owner_took_over: false,
    },
  },
  { ...base, id: '00000000-0000-4000-8000-000000000003', agent_session_ref: null },
];

describe('fork session fields on the list overview (28.120)', () => {
  it('keeps upstream columns exactly upstream, so an upstream client parses the reply', () => {
    const overview = compactSessions(sessions);
    for (const key of FORK_OVERVIEW_KEYS) expect(overview.columns).not.toContain(key);
    const reply = JSON.parse(JSON.stringify(withForkColumns(overview, sessions, true)));
    expect(sessionOverviewSchema.parse(reply)).toEqual(overview);
  });

  it('sends no fork list unless asked', () => {
    const overview = compactSessions(sessions);
    expect(withForkColumns(overview, sessions, false)).not.toHaveProperty('fork');
  });

  it('round-trips a pending prompt, a peer link and the rest, keeping null apart from absent', () => {
    const reply = JSON.parse(
      JSON.stringify(withForkColumns(compactSessions(sessions), sessions, true)),
    );
    const merged = mergeForkColumns(expandSessions(reply), reply);
    expect(merged).toEqual(sessions.map((session) => sessionSchema.parse(session)));
    expect(merged[1]).toHaveProperty('pending_prompt', null);
    expect(merged[2]).not.toHaveProperty('pending_prompt');
    expect(merged[0]!.agent_session_ref).toBe('ref-1');
  });

  it('leaves the expansion alone for a host without the list, or a list that does not match', () => {
    const overview = compactSessions(sessions);
    const expanded = expandSessions(overview);
    expect(mergeForkColumns(expanded, overview)).toBe(expanded);
    expect(mergeForkColumns(expanded, { ...overview, fork: [{}] })).toBe(expanded);
    expect(mergeForkColumns(expanded, { ...overview, fork: 'nonsense' })).toBe(expanded);
  });
});
