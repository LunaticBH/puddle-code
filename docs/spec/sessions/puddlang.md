# Puddlang runs

[Back to SPEC](../../../SPEC.md)

Script execution is separate from placements, native conversations and runtimes.
Migration 024 adds `puddlang_runs` (profile, captured submission/hash, state,
result/error, timestamps) and ordered `puddlang_events`. Profile deletion
cascades these records once runs finish. Runs transition from running to
completed, failed, cancelled or interrupted; startup interrupts running records
without replaying source or turns. Migration 025 adds `sessions.agent_mode`,
defaulting existing placements to interactive. Migration 026 renames the stored
`scripted` value to `headless` while retaining all placement state and history.
Mode persists across resume and runtime placement switches.

`puddlang/` supervises single-file trusted TypeScript in child processes with
validated IPC. Handles resolve current runtime/placement ownership on each call.
Completion/failure retains agents; cancellation/deadlines stop owned agents and
interrupt pending asks on attached agents. Shutdown interrupts programmes;
ordinary session recovery remains independent. Targets must be existing
registered canonical worktree roots in the run's profile. Accounts resolve from
explicit selection, run default, matching profile default or sole logged-in
candidate; unavailable explicit/default choices never fall back.

The runner imports `puddlang`, `zod` and Node built-ins, strips erasable TypeScript
and stores the default export. Host Node must provide `module.registerHooks` and `module.stripTypeScriptTypes`. Source/results are
bounded to 256 KiB; defaults are 50 turns, 8 agents and one hour (caps 1,000, 32,
24 hours). The host permits 16 active runs; each run allows 64 pending/4,096 total
operations. Programmes have host OS authority, not a sandbox. See
[puddlang](../../guides/puddlang.md) for the full contract.
