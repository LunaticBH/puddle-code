# Huddle · Integration secrets, bindings and admission

[Back to CLAUDE](../../../CLAUDE.md)

Application 28.23 and owner `integrationSecrets: 1` resolve secret-editor references
through `huddle/integrations/secrets.ts`. Require exact private host grants for
profile/project/huddle/canonical worktree, bounded private same-user files and
redacted errors. Recheck before activation and each worker startup. Pass values
only in private startup envelopes, never captured jobs, bindings, journals,
environments or command arguments. Share the resolver across script, trigger and
readout workers, including retained observation. Redact secret-worker logs/errors
before owner callbacks; typed outputs remain trusted adapter data. Existing workers
retain values until interrupted/stopped. Document host-side configuration and
rotation in `docs/guides/huddle/integrations.md`; never read provider account credentials.

When a huddle placement is absent but its project still exists, render retained
graph/layout drafts through `windows/recovery/MissingHuddle.tsx`. The graph tab
uses `huddle/documents/HuddleTabClose.tsx` to select known source paths or retained
paths through `tabHoldsFile`, register the ordinary close action and preserve
multi-file discard review without a session row. Tabs without retained text still
register an ordinary close handler. Do not fetch files or start owners to recover.

Unavailable-project recovery must render huddle targets returned by
`desktopPaneCloseReview`, not just editor tabs: those targets already own their
retained graph/layout buffers, so they are absent from the orphan list. Keep the
view in `windows/recovery/HuddleRecovery.tsx`, using shared `tabHoldsFile` matching
and the existing multi-file close policy. Recover without a project/session lookup
or runtime/file mutations. Preserve independent views when closing a graph.

The IDE's Start and run action composes existing Start, revision review and Run
requests under one pending mutation in `web/features/huddle/execution/start-and-run.ts`.
Require revision-review support (28.10), validate both inputs before Start, then
verify the returned exact target, saved digest and variables before sending once.
Connection changes or uncertain replies stop the sequence and require observation;
never restart, retry, select another owner or roll back the started graph. Start
still arms automatic triggers. The standalone controls retain their existing gates.

Huddle prompt previews live in `web/features/huddle/inspector/PromptPreview.tsx`.
Use the self-contained formatter in `shared/huddle/templates/prompts/format.ts`;
`scripts/build-huddle-types.mjs` also publishes its exact editable source into
node templates. Keep sample data local and separate from saved bindings or Run
input. Preview standard substitutions only; never evaluate custom project scripts.
No wire or runtime version change is needed for this editor feature.

Node binding previews live beside them in `BindingPreview.tsx` and use shared
`resolveHuddleParameters` against the graph draft after Apply setting. Sample
variables stay local; defaults and validation match Start/Apply. Resource selectors
are not host resolution evidence: actual captured bindings remain in Active
revision. Never execute project modules or retrieve private host values for preview.

Application 28.29 and runtime `admission: 1` enable graph-default queue/coalesce/drop
plus `execution.triggerAdmission[node]` overrides and per-source queue limits.
Keep policy decisions in `runtime/huddle/state/executions.ts`, with SQL source-work
inspection in `state/admission.ts`; every trigger uses this same transaction.
Coalesce supersedes only pending work matching pinned source, port, revision and
activation, never running work or agent turns. Drop records a cancelled root when
that source is busy or a queue bound is reached. Preserve each event and its
dedup identity, persist disposition/cancellation reason, and advance the source
cursor atomically. Capacity/budget refusal rolls back replacement too. Superseded
admissions still consume daily budget; dropped events do not, but retain bounded
history. Public history keeps its existing cancelled/error projection. Gate new
source settings before launch/Apply and independent owner activation. Editor
overrides live under `inspector/settings/` and are removed with their trigger node.

Application 28.27 adds manual/review-loop creation starters in
`shared/huddle/templates/graphs/`, composed from existing node template source.
Publish them through normal inactive creation gates, with layout/docs/input fixtures
and manifest last. Share the same files with the authoring kit. Review-loop leaves
agent choices unset, explicitly declares the selected worktree, bounds feedback to
five rounds/ten turns and sends only approval to Result. Never create or choose
agents implicitly. Keep NewHuddleSource beside the creation dialogue.
