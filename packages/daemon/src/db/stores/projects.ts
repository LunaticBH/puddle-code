import { randomBytes } from 'node:crypto';
import type {
  CreateProjectRequest,
  PatchProjectRequest,
  Project,
  ProjectColour,
  ProjectKind,
} from '@puddle/shared';
import { ApiError } from '../../http/errors.js';
import type { Db } from '../db.js';

interface Row {
  id: string;
  profile_id: string;
  repo_id: number;
  name: string;
  abbrev: string | null;
  colour: ProjectColour | null;
  archived: number;
  /** Migration 056. Anything but `chat` reads as an ordinary code project. */
  kind: string;
  created_at: string;
  updated_at: string;
}

function toProject(r: Row): Project {
  return { ...r, kind: r.kind === 'chat' ? 'chat' : 'code', archived: r.archived === 1 };
}

const PROJECT_ID = /^[0-9a-f]{10}$/;

/** A new project id: 10 hex characters (5 random bytes), short and stable URL handles. */
export function newProjectId(): string {
  return randomBytes(5).toString('hex');
}

export class ProjectStore {
  constructor(private readonly db: Db) {}

  /** Runs `fn` in one SQLite transaction, so a chat project's repo and project rows land together. */
  transaction<T>(fn: () => T): T {
    return this.db.transaction(fn)();
  }

  /**
   * `id` lets a chat project's prepare allocate the id before its row exists
   * (memory and history M16a). Any `UNIQUE` failure, a clash on the primary
   * key included, answers 409 `project_exists`. Two random ids clash with a
   * chance of 1 in 2^40 per pair, as they always did, so no lookup is made.
   */
  create(
    input: CreateProjectRequest,
    kind: ProjectKind = 'code',
    id: string = newProjectId(),
  ): Project {
    if (!PROJECT_ID.test(id)) throw new Error('invalid project id');
    const now = new Date().toISOString();
    try {
      this.db
        .prepare(
          `INSERT INTO projects (id, profile_id, repo_id, name, abbrev, colour, kind, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          id,
          input.profile_id,
          input.repo_id,
          input.name,
          input.abbrev ?? null,
          input.colour ?? null,
          kind,
          now,
          now,
        );
      return this.get(id);
    } catch (e) {
      if (e instanceof Error && e.message.includes('UNIQUE')) {
        throw ApiError.conflict(
          'project_exists',
          `project '${input.name}' already exists in this profile`,
        );
      }
      throw e;
    }
  }

  /** All projects (including archived); callers filter by `archived` as needed. */
  list(profileId?: string): Project[] {
    const rows = (
      profileId === undefined
        ? this.db.prepare(`SELECT * FROM projects ORDER BY created_at`).all()
        : this.db
            .prepare(`SELECT * FROM projects WHERE profile_id = ? ORDER BY created_at`)
            .all(profileId)
    ) as Row[];
    return rows.map(toProject);
  }

  get(id: string): Project {
    const row = this.db.prepare(`SELECT * FROM projects WHERE id = ?`).get(id) as Row | undefined;
    if (!row) throw ApiError.notFound('project', id);
    return toProject(row);
  }

  /** Edit appearance; the UNIQUE(profile_id, name) collision surfaces as a 409. */
  update(id: string, fields: Omit<PatchProjectRequest, 'archived'>): Project {
    const sets: string[] = [];
    const args: unknown[] = [];
    if (fields.name !== undefined) {
      sets.push('name = ?');
      args.push(fields.name);
    }
    if (fields.abbrev !== undefined) {
      sets.push('abbrev = ?');
      args.push(fields.abbrev);
    }
    if (fields.colour !== undefined) {
      sets.push('colour = ?');
      args.push(fields.colour);
    }
    if (sets.length === 0) return this.get(id);
    try {
      this.db
        .prepare(`UPDATE projects SET ${sets.join(', ')}, updated_at = ? WHERE id = ?`)
        .run(...args, new Date().toISOString(), id);
    } catch (e) {
      if (e instanceof Error && e.message.includes('UNIQUE')) {
        throw ApiError.conflict(
          'project_exists',
          `a project named '${fields.name}' already exists`,
        );
      }
      throw e;
    }
    return this.get(id);
  }

  /** Hide/show a project; reversible, never touches its sessions or data. */
  setArchived(id: string, archived: boolean): Project {
    this.db
      .prepare(`UPDATE projects SET archived = ?, updated_at = ? WHERE id = ?`)
      .run(archived ? 1 : 0, new Date().toISOString(), id);
    return this.get(id);
  }

  touch(id: string): void {
    this.db
      .prepare(`UPDATE projects SET updated_at = ? WHERE id = ?`)
      .run(new Date().toISOString(), id);
  }
}
