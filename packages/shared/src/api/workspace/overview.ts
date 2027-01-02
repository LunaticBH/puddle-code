import { z } from 'zod';
import { sessionSchema, type Session } from '../agents/sessions.js';
import { projectSchema } from './projects.js';
import { profileSettingsSchema } from '../profiles.js';
import { FORK_OVERVIEW_OMIT } from '../../fork/session-overview.js';

// List views have no use for provider references, git details or shell cwd.
// Name the columns once so optional columns may evolve without positional skew.
const summary = sessionSchema.omit({
  agent_session_ref: true,
  conversation_id: true,
  parent_conversation_id: true,
  git_summary: true,
  cwd: true,
  // Fork fields travel in their own `fork` list (fork 120), so these columns stay upstream's.
  ...FORK_OVERVIEW_OMIT,
});
export const sessionOverviewSchema = z.object({
  columns: z.array(summary.keyof()),
  rows: z.array(z.array(z.union([z.string(), z.number(), z.boolean(), z.null()]))),
});
export type SessionOverview = z.infer<typeof sessionOverviewSchema>;

export function compactSessions(sessions: Session[]): SessionOverview {
  const columns = summary
    .keyof()
    .options.filter((key) => sessions.some((session) => session[key] !== undefined));
  return { columns, rows: sessions.map((session) => columns.map((key) => session[key] ?? null)) };
}

export function expandSessions(page: SessionOverview): Session[] {
  return page.rows.map((row) => {
    const values = Object.fromEntries(
      page.columns.flatMap((key, index) =>
        row[index] === null && summary.shape[key].isOptional() ? [] : [[key, row[index]]],
      ),
    );
    return { ...summary.parse(values), agent_session_ref: null };
  });
}

export const workspaceOverviewSchema = z.object({
  project: projectSchema,
  overview: sessionOverviewSchema,
  settings: profileSettingsSchema.optional(),
  projects: z.array(projectSchema).optional(),
});
export type WorkspaceOverview = z.infer<typeof workspaceOverviewSchema>;
