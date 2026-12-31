# Bounds and automated evidence

[Back to huddle](../README.md)

## Bounds and defaults

Document limits: 256 nodes, 1,024 edges, 64 ports/parameters per component,
128 captured files, 256 KiB per file and 4 MiB per source bundle. Runtime JSON
values are limited to 256 KiB, depth 16 and 8,192 visited values. Discovery scans
at most 4,096 directory entries and accepts at most 512 huddle ids per worktree.
Graph diagnostics are bounded; source discovery reports a malformed sibling
without hiding healthy definitions.

Execution settings already have validated defaults: one concurrent execution,
50 turns, eight cumulative agent spawns, one hour, 128 queued events, 100 daily
executions, 32 daily spawns and 512 invocations per execution. Queuing defaults to
`queue`, cleanup to `stop-owned`. The ledger enforces admission, deadline,
concurrency and cumulative turn/spawn/invocation bounds. The router enforces
feedback rounds. Coalescing/drop policies, provider dispatch and full lifecycle
cleanup still need owner/control integration. Blank graphs can be saved as documents but fail
activation validation until a trigger exists.

## Automated evidence

The foundation's targeted suite covers document/schema/value limits, bounded
feedback versus unbounded cycles, worktree declarations and resource-variable
types, literal/default resolution, prompt interpolation, duplicate identities,
source digests, concurrent edits, multiple sibling huddles, unsupported formats,
missing components, symlink/path escapes and data-only inspection of source that
would throw if imported.

Run from the repository root with the installed dependencies:

```sh
node node_modules/vitest/vitest.mjs run packages/shared/test/huddle packages/daemon/test/huddle
node node_modules/typescript/bin/tsc -b packages/shared packages/daemon
node node_modules/eslint/bin/eslint.js packages/shared/src/api/huddle packages/shared/src/huddle packages/shared/test/huddle packages/shared/test/helpers/huddle.ts packages/daemon/src/huddle packages/daemon/src/puddlang/huddle packages/daemon/test/huddle
node node_modules/eslint/bin/eslint.js packages/shared/src/runtime/huddle packages/daemon/src/runtime/huddle packages/daemon/test/helpers/huddle
node node_modules/vitest/vitest.mjs run packages/daemon/test/huddle/workers packages/daemon/test/puddlang
```

Verified 2026-11-08: the expanded shared-package plus huddle-definition run passed
171 tests in 21 files. Shared/daemon TypeScript builds and the scoped ESLint check
passed. The roadmap's JSON example parses with the implemented definition schema.
The subsequent node/event increment passed 32 huddle tests across six files,
shared/daemon TypeScript builds and its scoped ESLint check. Tests include exact
turn identity, forged extension scope rejection, unknown delivery, invalid node
ports/settings/approval, immutable inputs, unacknowledged/late emissions and
cancellation. Test fixtures
live in `shared/test/helpers/huddle.ts` and are not installed components.
The ledger increment passed the expanded shared/huddle suite: **197 tests in
27 files**, including **17 new ledger tests**. Shared/daemon TypeScript and scoped
ESLint passed. Tests cover cursor/queue rollback, duplicate/conflicting events,
writer exclusion and identity, daily/cumulative/concurrency limits, byte-bounded
pagination, reserved outcomes under pressure, atomic completion/routing rollback,
cancelled/unknown operation distinctions and late outcomes after interruption.
An isolated subprocess recorded dispatch, wrote one test file and killed itself
with SIGKILL. Reopening retained consumption; recovery refused redispatch and the
file still contained exactly one write. A separate check rejected a newer ledger
version without changing its database bytes. These checks establish ledger
durability, not complete runtime/service/provider continuity. There are no
operational huddle commands or application migrations yet.

The routing increment passed **211 tests across 30 files** in the expanded
shared/huddle suite, plus shared/daemon TypeScript and scoped ESLint. Its fake
coder/reviewer graph completes three rounds across repeated ledger reopen, exits
on approval and refuses further admission after a configured round limit.
Interleaved root events and explicit event emissions retain separate join inputs;
partial joins survive reopen; repeated delivery does not add invocations; budget
exhaustion and invalid destinations roll back fan-out and acknowledgement together.
Further checks cover alternatives, late optional inputs, forged emission kinds,
failed branches and cancellation of incomplete joins. This is no evidence of
provider-native turn completion or daemon-replacement continuity.

Worker verification uses real child processes with bundled runtime helpers. It
covers captured local imports, wrong manifests/wrappers, undeclared imports,
runtime port checks, acknowledged emissions, correlated fake agent requests,
missing worktree/capability refusal, unawaited calls, deadlines, cancellation,
runaway logging and child crashes. A graph/ledger integration fixture captures a
multi-file component, changes its worktree source, then executes the original
captured bytes and retains one downstream result across ledger reopen. The
archive-layout smoke runs in this fixture suite. The expanded shared, huddle,
puddlang and runtime framing/encoding/decoding suite passed **279 tests in 38
files**, with shared/daemon TypeScript and scoped ESLint passing. Additional
worker checks cover a positively failed spawn and observe entry into the busy
script before deadline termination. A full isolated `build-tarball.mjs --stage-only`
build on macOS arm64 passed executable metadata, the existing puddlang smoke and
the new multi-file worker smoke under pinned Node **22.21.1**. This is staged
archive evidence; no archive was published or installed, no daemon service was
started, and native supervision remains unverified. Existing puddlang
tests also cover the shared client extraction. A stale schema-39 migration fixture
was corrected to remove the later window-arrangement column before replaying
migrations.

The retained-revision and scheduler increment passed **298 tests in 41 files**
across shared, huddle, puddlang and runtime framing/encoding/decoding suites, plus
shared/daemon TypeScript and scoped ESLint. Revision tests cover immutable
publication, corruption/symlink refusal, closure validation, quotas, stale Apply,
duplicate activation and failed activation without pointer changes. Real worker
tests cover manual execution through a result readout, queued source retained
across Apply, feedback exit and exhaustion, script failure, event readouts while
the source worker remains active, and busy-worker interruption with queued-root
cancellation. A saturated-ledger check proves control interruption and root/node
cancellation can still record a maximally JSON-escaped bounded reason. These
checks run the scheduler in an isolated test owner; they do not establish an
independent installed service or daemon-replacement continuity.

The owner-process increment passed **377 tests in 50 files** across shared,
huddle, puddlang, framing/encoding/decoding, host-memory, lifetime and daemon-ownership
regression suites. After fixing active-scheduler wake-up on new admission, all
**16 owner/scheduler tests** passed again. Seven owner tests use real isolated
processes: controllerless script completion
and replacement adoption, deliberately discarded Run acknowledgement, wrong
secret/scope and stale epoch refusal, busy-worker interruption, missing host-grant
refusal, pinned-build refusal and concurrent admission while another root is active.
They also verify consumed-launch replay refusal
and exclusive runtime ownership. Two scheduler checks verify refusal before
worker start under memory pressure and release of managed charges after exit.
Existing agent/terminal daemon-ownership and detached-lifetime checks passed.
Shared/daemon TypeScript, scoped ESLint and formatting checks passed. An earlier
focused run also passed 159 tests with the opt-in native launchd default-launch
test skipped; no native huddle
supervision, packaged huddle launch or production daemon adoption is claimed.

Capability admission tests cover missing role metadata, each unsupported contract,
build/protocol mismatch, oversized/symlink metadata, absent/escaped helpers and
selector replacement within the same version. The process fixture also refuses
unsupported launch requirements and adopts a live owner after its default changes
to an older unsupported runtime. The expanded shared/huddle, installed-release
and historical host-capability suite passed **290 tests in 40 files**; shared/daemon
TypeScript, scoped ESLint and formatting checks passed. A fresh isolated macOS arm64 archive staging run
emitted the new passive file and passed executable metadata, puddlang runner and
huddle worker smoke checks under Node 22.21.1. It neither installed nor published
software and did not start a service.
