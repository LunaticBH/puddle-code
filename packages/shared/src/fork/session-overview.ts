import { z } from 'zod';
import { sessionSchema, type Session } from '../api/agents/sessions.js';
import type { SessionOverview } from '../api/workspace/overview.js';

/**
 * The session fields the fork's views read that upstream's list overview (28.43) leaves out
 * (application 28.120, docs/roadmap/upstream-merge.md). Chat, the switch and the peer view need
 * them on every listed session, and must never read them one session at a time.
 */
export const FORK_OVERVIEW_KEYS = [
  // Upstream omits it from list views too. Chat reads it from the listed session.
  'agent_session_ref',
  'agent_model',
  'agent_effort',
  'peer_control',
  'peer',
  'limit_reached_at',
  'pending_prompt',
  'account_switching',
] as const;
export type ForkOverviewKey = (typeof FORK_OVERVIEW_KEYS)[number];

const pickAll = Object.fromEntries(FORK_OVERVIEW_KEYS.map((key) => [key, true])) as {
  [K in ForkOverviewKey]: true;
};

/**
 * For `sessionSchema.omit` in upstream's overview: the fields only the fork has, so upstream's
 * columns stay exactly upstream's. `agent_session_ref` is omitted there already.
 */
export const FORK_OVERVIEW_OMIT = (({ agent_session_ref: _ref, ...forkOnly }) => forkOnly)(pickAll);

/** The query a client adds to `?overview=list` or `?overview=open` to receive `fork`. */
export const FORK_OVERVIEW_QUERY = 'fork_columns';

/**
 * One listed session's fork fields, in the order of the overview's rows. A field the session
 * does not have is absent, so null keeps its own meaning (`pending_prompt: null` is "none open",
 * an absent one is unknown).
 */
export const forkSessionFieldsSchema = sessionSchema.pick(pickAll).partial();
export type ForkSessionFields = z.infer<typeof forkSessionFieldsSchema>;

export const forkSessionOverviewSchema = z.object({
  fork: z.array(forkSessionFieldsSchema).optional(),
});

/** Adds `fork` to an overview when the client asked for it. */
export function withForkColumns<T extends SessionOverview>(
  overview: T,
  sessions: Session[],
  asked: boolean,
): T & { fork?: ForkSessionFields[] } {
  if (!asked) return overview;
  return {
    ...overview,
    fork: sessions.map((session) => {
      const fields: Record<string, unknown> = {};
      for (const key of FORK_OVERVIEW_KEYS)
        if (session[key] !== undefined) fields[key] = session[key];
      return fields as ForkSessionFields;
    }),
  };
}

/**
 * Puts the fork fields back on sessions expanded from an overview. A host without 28.120 sends
 * no `fork`, and a list whose length does not match is ignored, so the sessions stay as
 * upstream's expansion made them.
 */
export function mergeForkColumns(sessions: Session[], overview: unknown): Session[] {
  const parsed = forkSessionOverviewSchema.safeParse(overview);
  const fork = parsed.success ? parsed.data.fork : undefined;
  if (!fork || fork.length !== sessions.length) return sessions;
  return sessions.map((session, index) => ({ ...session, ...fork[index] }));
}
