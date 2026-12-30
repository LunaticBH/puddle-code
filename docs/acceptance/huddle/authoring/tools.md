# Schemas, revision inspection, CLI, MCP and assisted editing

[Back to huddle](../README.md)

## Implemented: packaged authoring schemas, types and extension fixtures

`pudl huddle authoring [asset-path]` now lists or reads a client-bundled kit before
opening any daemon/SSH connection. Matching MCP tool `huddle_authoring` takes
`{}` or `{path}` on an existing MCP connection and makes no host calls. Replies
label the bundled application version and `source: "bundled-client"`; they do not
claim target-host support. Exact inventory names select data, never filesystem
paths. Reads do not write project files, import adapters, create sessions or
activate graphs. No HTTP/WS or versioned runtime/storage contracts change.

The kit contains four structural JSON Schemas, standalone generated wrapper types,
editable transform/pull-feed/report components, two graph examples and fake event,
gap, confirmation and transform fixtures. Schemas preserve optional source fields
and reference the supported recursive port/parameter subset. Nonrepresentable
refinements remain enforced by normal source/graph/runtime validation. Associate
schemas in editor settings; strict source documents do not accept `$schema`.
`scripts/build-huddle-types.mjs` derives types from real wrapper/context/agent
contracts and supports `--check`. The standalone declarations use zod 4 for
structured asks; authors need that development dependency when type-checking.

The examples use the normal manifest/dependency closure. Pull-feed emission is
acknowledged before cursor progress, gap reporting stops polling, and close aborts
pending I/O and clears timers. Requests and response bytes are bounded. Report
requires an explicit confirmed receipt; errors, oversized/invalid or lost replies
remain unknown with no retry. Its idempotency header does not change the declared
non-idempotent support policy. Credentials and real-service semantics must be
supplied separately. The bundled skill routes authoring agents to these assets.

Verification: **93/93 tests in eight files passed** with one Vitest worker,
covering authoring assets, current CLI/MCP source/placement/execution/review tools
and programme MCP regression. New tests compare generated declarations with the
current SDK, verify public type compatibility and type-check every template;
capture both example graphs through production source validation; run templates
through real wrapper/contract boundaries with fake network responses; and cover
acknowledgement ordering, gaps, refused admission, pending-I/O cancellation,
confirmed/unknown delivery and oversized replies. Kit reads reject unknown paths
and scope fields; MCP kit access makes no host calls on unsupported connections.
Shared/daemon/CLI and web TypeScript, changed-source ESLint/formatting, declaration
drift checks and bundled skill validation pass. Production web/CLI builds pass.
The packaged CLI lists and reads all 20 assets with an unavailable daemon home,
rejects traversal and connection/worktree flags, and advertises the command in
help. The copied frontend contains the updated authoring skill. No production
daemon, native desktop, external service or real provider was used.
Remaining: real-provider authoring and integration acceptance, managed secrets,
owner recovery, agent restart/native feedback, graph save/view persistence
and remaining platform/packaged lifecycle acceptance. Earlier authoring-asset
remaining-work notes below are superseded by this increment.

## Implemented: active revision inspection and saved-source review

Application **28.10** exposes local/SSH read-only `revision` and `diff` POST routes
under the existing huddle session path. Both bind an exact inspected owner target;
diff also requires the saved `expected_digest`. The response includes the active
revision, application time, explicit variables/worktree and resolved node bindings,
plus the captured file/contract inventory. Each entry reports before/after SHA-256
and UTF-8 byte counts and retained/unchanged/added/removed/modified status. Optional
`entry: {kind: 'file' | 'component', path}` selects exact source text or a canonical
resolved contract. An absent side is null, distinct from an empty file. Saved
validation diagnostics remain visible. No module import, execution, source save,
activation, revision publication or agent resource admission occurs during review.

`runtime/huddle/state/readers/activation.ts` checks an existing ledger-1 database
with `readonly`/`fileMustExist`, a bounded SQL projection and a consistent read
transaction. It validates the retained identity/control against the inspected
owner, then the activation id/worktree. It neither takes the writer claim nor
creates/migrates a database. Existing WAL coordination files must be present and
private. `readRetainedHuddleRevision` reads without creating revision directories;
it checks content integrity, graph closure/huddle identity and that the restored
digest matches the requested filename. A different valid revision copied under
the requested digest is rejected. Ordinary owner reads now share that check too.

One controller review workspace runs at a time, with eight queued/in-progress
requests; waiting requests retain only their small request values. Comparison
uses normal registered worktree capture/repository locking. Authority and the
complete owner target are checked after asynchronous work. A source edit or
lifecycle change rejects review without substituting a later revision. Missing
project source still permits retained-only review on a connected owner. Recorded source inspection is now available through 28.13; retained history is
available through 28.12 as described above.

The IDE exposes **Active revision** and includes a read-only comparison in
**Apply saved** on supporting hosts. It shows files and resolved node contracts,
with active variables/bindings in a disclosure and unchanged entries available
explicitly. Apply variables start from the current activation. Unsaved source is
excluded; the submitted digest/target remain those reviewed. An intervening edit
cannot silently become the applied revision. History and huddle comparisons share
`features/diff/ReadOnlyDiff.tsx`, with independently owned models and explicit
model detach/disposal. Older hosts retain their existing Apply flow.

`pudl huddle revision|diff SESSION_ID --request JSON` and matching read-only MCP
tools reuse these endpoints. Capability gating requires 28.10. Overview requests
contain no source text; selected-entry requests return one pair of texts, bounded
by the existing retained-record limit. Clients reject substituted target/digest/
entry replies. Existing runtime observation replies remain unchanged. Ordinary
runtime 1.2, remote 5, database 49, owner and ledger contracts are unchanged; old
compatible owners require no new IPC or capability to be inspected.

Verification: **600/600 tests in 101 files passed**, with one Vitest worker,
covering daemon huddles, CLI/MCP tools, shared contracts, web huddle logic and
history logic. New cases exercise exact retained/saved source and contracts,
missing source, stale lifecycle/digests, authority revocation, bounded concurrent
review, read-only WAL observation, corrupt or substituted revisions, and CLI/MCP
capability/response checks. Headless review and existing lifecycle browser checks
pass, including Monaco model switching, light/dark themes, reduced motion,
preserved variables, stale Apply rejection and older-host gating. No production
daemon, native desktop or real agent provider is used. Shared/daemon/CLI and web
TypeScript, changed-source ESLint/formatting, semantic token checks and bundled
skill validation pass. Production web and CLI builds pass; packaged help lists
revision/diff and the copied frontend contains the updated authoring skill.

Remaining overall: owner recovery, authoring schema/type/component assets,
agent resume/restart and native feedback, full graph-save/view persistence and
provider/platform/packaged acceptance.

## Implemented: CLI/MCP archive and placement observation

`pudl huddle session|archive|unarchive SESSION_ID` and matching
`huddle_session|archive|unarchive` MCP tools now share the ordinary session routes.
Their strict arguments contain only the placement UUID; connection host/profile
remain fixed. `cli/src/huddle/placement/` first uses the scoped huddle runtime
inspection route to verify profile and kind before entering host-wide session
routes. Placement UUID, project/profile and definition worktree are immutable.
These tools require the existing 28.2 capability floor; no public HTTP/WS, runtime,
remote, database or ledger format changes are introduced.

Archive targets the current placement owner using the sidebar's shutdown and
captured cleanup policy, then hides the placement. It does not claim the reviewed
exact-incarnation semantics of Stop. Unarchive returns `exited`, never starts an
owner, registers onboarding, recreates a missing worktree or restores an archived
project. Session observation reports placement state after an uncertain reply.
Failed scope checks never dispatch to session routes; failed/malformed mutation
replies retain observation guidance without retry, fallback or implicit reads.
MCP annotations mark archive/unarchive as mutations without replay promises.

Verification: **75/75 tests in 6 files passed**: 67 CLI/MCP source, execution,
placement and programme-MCP tests plus eight daemon adoption/session-boundary
checks, with one Vitest worker. Placement cases cover profile/kind/authority
rejections, unsupported hosts, malformed/mismatched replies, exact one-shot
forwarding, strict UUID/option validation, lost replies and stdio dispatch.
The real temporary-daemon test archives a running isolated huddle through the CLI,
confirms retired ownership before success, observes archived placement state,
unarchives to stopped and verifies the cancelled script never completes. Real
cross-profile and ordinary-agent attempts are rejected before archive. The fixture
asserts the stored canonical worktree, including macOS symlink resolution. Existing
session-boundary coverage confirms no onboarding registration after unarchive.
No production daemon, native desktop or real agent provider is used. Ten additional
connection/outcome regression tests pass. Shared/daemon/CLI and web TypeScript,
changed-source ESLint/formatting and bundled skill validation pass. Production web
and CLI builds pass; packaged help lists the placement commands and the copied
frontend contains the updated skill.

Remaining: owner recovery, standalone authoring assets,
agent restart/native feedback, owner recovery and platform/provider acceptance.

## Implemented: CLI/MCP placement and runtime controls

`pudl huddle create --name NAME` and `open <huddle-id>` use explicit project/worktree
scope and return inactive placements. Existing open does not resume/unarchive or
start a runtime. `runtime`, `start`, `apply`, `run`, `interrupt`, `resume`, `stop`,
`history` and `observe-readout` use the immutable session id and, except runtime,
an explicit `--request JSON` body. No variables, event ids or targets are inferred.
Source validation does not authorise execution. Core controls require application
28.2; readout observation/optional history flags require 28.6. Runtime inspection
opts into readout support/custom-trigger health only at 28.6/28.7 respectively.

Shared MCP contracts live under `shared/api/huddle/tools/`; CLI execution dispatch
and catalogue gating live in `cli/src/huddle/execution/`. Matching MCP tools take
strict `{session_id, request}` (runtime takes `{session_id}`). Source create/open
retain flat scope arguments. Read-only annotations apply only to observations;
execution tools do not promise idempotent replay. JSON Schema presents JSON types
and their bounds while actual calls retain the existing bounded custom validator.
No existing public HTTP/WS, runtime, remote, database or ledger contracts change.

All calls use the selected local/SSH authority/profile. Mutations send once with
the supplied source digest/complete owner target; no preflight silently substitutes
newer values. Failed or malformed mutation replies explain that acceptance may be
uncertain and direct callers to observation. They never retry or fall back. Resume
uses existing rearm semantics, Run acceptance is separate from completion, history
returns one bounded page, and readout observation never redelivers. The tools share
the host services' stale-source, target, authority, capability and cleanup checks.

Verification: **89/89 tests in 8 files passed**, covering source/placement/control
clients, MCP dispatch/annotations, capability gates, bounded JSON, missing review
fields, exact request values and lost/malformed mutation responses, plus existing
host authoring/execution and puddlang regressions. The new CLI integration runs
against real temporary host routes and an isolated owner: create/open remain
inactive; Start/Apply use saved revisions; stale digests and targets fail; a lost
accepted Run is observed through one completed execution without replay; Interrupt,
Resume and Stop preserve the expected lifecycle. No production daemon or native
provider/desktop is used. Shared/daemon/CLI and web TypeScript, changed-source
lint/formatting and skill validation pass. The 30 execution-tool tests passed again
after bounding failure details so MCP truncation cannot hide observation guidance.
CLI/frontend production builds and packaged help pass; the copied frontend contains
the updated authoring skill. The installed-launch fixture also resolves compiled
shared output, so rebuild that package before running it after contract edits.
Remaining tool work: owner recovery,
standalone schema/types and component fixtures. Runtime recovery, agent restart
nodes, native feedback and platform/provider acceptance remain open elsewhere.

## Implemented: source CLI and MCP tools

`pudl huddle list`, `inspect <id>` and `validate <id>` require explicit `--project`
and absolute `--worktree` on the selected local/SSH host. They reuse the existing
running-daemon authority, profile selection and tunnel, and call only inactive
source GET routes. No client cwd inference, file upload, new daemon, provider
operation, placement or owner is involved. Inspect returns the shared saved
document. Validate projects its digest/diagnostics to `{valid, digest, diagnostics}`
and exits 1 for error diagnostics. Warnings alone pass. Root capture, authority,
malformed response and transport failures remain errors, never successful reports.
Validation does not type-check/evaluate TypeScript or prove runtime/resource admission.

Shared strict tool contracts live in `shared/api/huddle/tools/`; command parsing,
client projection and MCP dispatch live under `cli/src/huddle/`. `pudl mcp` exposes
`huddle_list`, `huddle_inspect`, `huddle_validate` only on a supporting connection.
They have read-only annotations, explicit source scope and no host/profile override
or activation flag. Invalid graphs return a normal validation report; invalid
calls/source reads return MCP tool errors. Both entry points use one host inspection
per validation and never retry automatically. The bundled authoring skill now
describes these tools and retains an IDE fallback for older/missing CLI installs.
No HTTP/WS, runtime, database or ledger version changes are needed.

Verification: **48/48 tests in 5 files passed** across CLI source tools, MCP,
local/SSH connection composition, existing programme outcomes and host authoring.
The new host integration uses real temporary source/worktree/database services:
it validates a saved custom component without evaluating its top-level code,
reports a broken port with its edge identity and a changed digest, rejects revoked
authority, and creates no placement/runtime even with the runtime capability file
removed. Client checks cover exact profile/encoded worktree routing, GET-only
requests, invalid scope/extra fields, incompatible peers, malformed/lost responses,
validation exit codes and MCP catalogue/dispatch. Earlier programme connection
tests had obsolete 26.x expectations; they now use the current major and mock
fetch explicitly rather than probing a port. Shared/daemon/CLI TypeScript,
changed-source lint/formatting and the skill validator pass. The production CLI
build and packaged help commands pass without contacting a daemon. The production
web build passes, and the CLI's copied frontend includes the revised authoring
skill with the actual huddle command syntax.
Remaining: standalone
schema/types and component fixtures, automatic account MCP binding if designed,
managed integration secrets and real-provider/platform acceptance.

## Implemented: IDE agent-assisted authoring

**Edit with agent** starts an ordinary managed agent in the huddle's exact
project worktree using an explicitly selected current-profile account and task.
The account field has no default or fallback; logged-out accounts are disabled,
and a removed selected account remains visible as unavailable. The backend's
normal session path retains provider/login/profile/worktree checks. Authoring
does not require scripted-turn support. Requests set `separate_branch: false`,
`separate_worktree: false`, exact `join_worktree`, and `skip_permissions: false`.
Successful creation navigates to the agent's ordinary session tab.

`web/features/huddle/authoring/` owns the dialog and prompt construction. Its
canonical `skill/puddle-huddle/SKILL.md` is a raw frontend asset embedded into the
initial prompt alongside JSON scope and the requested task. It does not modify
personal skills or depend on provider discovery. The skill covers directory/id
identity, contracts, explicit worktrees, feedback/operation limits and the
distinction between saved and active revisions. The current usage guide is
`docs/guides/huddle/authoring.md`.

The graph's source-dirty subscription is shared with execution controls and
includes open component drafts in this huddle's editor context. Unsaved source
or manifest/layout conflicts block launch; archived huddles cannot launch an
authoring session. File edits retain the ordinary editor's observation/conflict
behaviour. Neither session creation/completion nor file saving activates code.
Authoring session cleanup is independent of graph-owned agents. The ordinary
session mutation explicitly disables automatic retry, and each authoring review
consumes at most one creation attempt; a failed reply explains that a session may
already exist and requires closing/reviewing sessions before trying again.

Verification: the new `agent-authoring.browser.mjs` headless check passes against
the isolated UI-only fixture. It verifies explicit account choice, exclusion of
another profile/logged-out accounts, ordinary provider eligibility, preserved
removed-account selection, exact request/worktree/task/skill, dirty-manifest
admission, navigation, single pending submission and no retry after an accepted
creation loses its reply. No huddle execution request is sent. The authoring
dialog screenshot was reviewed. Existing editing, execution and spawn browser checks
also pass. The focused Vitest run passed 68 of 69 tests in 7 files; the existing
onboarding-notes watcher timed out and passed when rerun alone (69 distinct tests
covered). Web TypeScript, changed-source lint/formatting, skill validation,
semantic colour checks and diff checks pass. The production web build passes and
contains the canonical skill in the lazy huddle asset. No production daemon,
native desktop or real provider was launched.
Remaining authoring work: standalone schemas/types and complete extension examples,
Owner recovery, managed
integration secrets, and real-provider authoring evidence. No protocol, runtime
metadata, ledger or database format changes are introduced by this UI action.
