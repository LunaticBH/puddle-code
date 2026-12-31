# Git and shared worktrees

[Back to CLAUDE](../../../CLAUDE.md)

- Every Git mutation shares the `WorktreeManager` mutex keyed by the canonical Git common directory (`gitMutexKey`), so linked worktrees, source-control actions, fetches, and worktree lifecycle commands cannot race Git's lock files.
- New repositories default to an empty `default_base_branch`; migration 023 clears all existing defaults once, preserving later explicit choices. An empty repository default follows the branch currently checked out at its registered clone path for each new agent/terminal (detached HEAD falls back to `main`). Resolve it under the Git mutex; keep the setting empty and existing placement branches fixed. Explicit session branches/directories take precedence. The new-session dialogue must not submit an automatic branch/directory preview as a fixed choice. Sharing the registered clone also accepts its current unborn branch before the first commit; resolve that directory before requiring a branch ref, without synthesising a commit.
