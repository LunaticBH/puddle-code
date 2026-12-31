# SQLite data model

[Back to SPEC](../../../SPEC.md)

The [ordered migrations](../../../packages/daemon/src/db/migrations) define the schema. Follow foreign keys from profiles and projects to sessions when changing placement state. Check native conversation references separately when changing provider discovery or resume.

SQLite is the source of truth; a live PTY is an ephemeral attachment to an internal stable runtime, and a session row is an immutable Puddle placement. Native identity, parentage, cwd, title, timestamps, and existence come from `agent_conversations`; the public `Session.agent_session_ref`, `agent_title`, parent id, and missing flag are produced by joining its placement to that row. The same conversation may have placements in several projects, but only once per project and canonical worktree. Catalogue-created duplicates never acquire branch ownership; an exact live switch transfers it. Migration 021 deduplicates native refs within the owning profile while preserving every Puddle UUID, placement title/status/environment, log/event reference, and saved-layout reference; exact legacy placement duplicates remain aliases of the canonical row.

All timestamps are ISO 8601 UTC. Git operations against a given repository (worktree add/remove, fetch, branch creation, source-control mutations) are **serialised through a mutex keyed by its canonical Git common directory** in the daemon — linked worktrees share the same ref/index lock domain, and concurrent Git writes otherwise race on Git's own lock files and fail spuriously.
