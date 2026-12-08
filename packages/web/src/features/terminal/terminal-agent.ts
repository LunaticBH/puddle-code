import type { Session } from '@puddle/shared';

/**
 * The one value a terminal reads from the whole session list (roadmap responsiveness L5): the
 * agent type of its own session, `''` for an agent session with no recorded agent, or null
 * when the stream is not an agent session. A primitive, so a status patch or any change to
 * another session leaves it equal and never renders the terminal again.
 */
export function terminalAgent(stream: string) {
  return (sessions: Session[]): string | null => {
    const session = sessions.find((row) => row.id === stream);
    return session?.kind === 'agent' ? (session.agent_type ?? '') : null;
  };
}
