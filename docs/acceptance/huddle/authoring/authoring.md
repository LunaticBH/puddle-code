# Bindings, starters, copies and flow nodes

[Back to huddle](../README.md)

## Implemented: local node binding preview

**Preview bindings** in the node inspector resolves the current graph draft after
Apply setting using shared `resolveHuddleParameters`. Sample variables initially
show declared defaults; required/missing variables, schema mismatches and invalid
parameters use the same validation as activation. The bounded JSON input and
output remain local to the open inspector. Closing the preview discards its sample;
no source write, owner request, module execution or private host read occurs.
The UI distinguishes requested resource selectors from actual host resolution;
**Active revision** remains the place to inspect captured runtime bindings.

Verification: the existing editable-template browser check binds Prompt agent's
worktree to a variable and verifies missing-variable, malformed JSON and type
errors, plus resolved worktree/session/prompt settings. Saving retains the tagged
variable binding but not the sample value. The fixture also confirms no
Start/Run/Resume request. Headless Chromium uses only the UI fixture. Web TypeScript,
scoped lint, formatting and semantic-token checks accompany the change; no host or
runtime protocol changes are needed.

## Implemented: missing-placement draft recovery

A huddle tab whose placement is absent from an otherwise available project now
renders its retained graph/layout text through `windows/recovery/MissingHuddle`.
Each file has the existing local download control. The graph stays unavailable;
recovery does not invent a session, read host files, start an owner or send prompts.
The shared retained-buffer hook tolerates an unavailable profile without creating
a store for a fabricated profile identity.

`huddle/documents/HuddleTabClose` retains the ordinary multi-file close policy:
known placements use their manifest/layout paths, while absent placements derive
paths from retained buffers through shared `tabHoldsFile`. The exact pane/tab close
handler remains registered, including for empty missing-placement tabs. The tab
button and Close tab action can no longer bypass or lack the dirty review solely
because the session row is absent. Existing last-view retention and native window
close coordination are reused. No protocol or host behavior changes are needed.

Verification: the existing `test:windows:headless huddle-recovery` case now starts
with a missing placement in an available project. Both retained texts are visible;
the tab button and registered Close tab action each require review, and Keep editing
preserves both. It then removes the project and reruns the existing download,
grouped-discard and unrelated-draft preservation checks. No host file or huddle
mutation occurs. This uses headless Chromium, the real window working set and
synthetic native bridges, not Electron or a daemon. Web TypeScript, scoped lint,
formatting and semantic-token checks pass. Actual native window gestures and
provider/platform acceptance remain separate.

## Implemented: kind-aware recovery and presentation audit

The first source audit of remaining agent/terminal assumptions found and corrected
three user-visible gaps. `puddle status` now labels a huddle as `huddle` instead of
falling back to `agent`; tab tooltips show its Puddle glyph and kind. More seriously,
`ProjectRecovery` skipped huddle targets returned by `desktopPaneCloseReview`.
Those targets already owned their retained graph/layout buffers, so the buffers
were absent from the orphan list too and became invisible during project loss.

`windows/recovery/HuddleRecovery.tsx` now displays every retained buffer held by
the graph tab using `tabHoldsFile`, with local text/download access and one grouped
close action. The normal multi-file `EditorTabClose` registers the exact pane/tab
close key, respects other views, and offers keep/discard review. It needs no
project/session lookup and never starts an owner or recreates host files. Account
migration/handoff also explicitly reject non-agent placements with an accurate
error instead of calling every non-agent a terminal.

Inspected boundaries and findings:

| Boundary | Evidence and disposition |
| --- | --- |
| Creation/schema | `shared/api/agents/sessions.ts` intentionally restricts ordinary session creation to `AgentTerminalKind`; huddles use their dedicated creation path. No widening needed. |
| Agent operations | `sessions/service.ts`, `sessions/migration/`, `sessions/runtime/` and huddle agent dispatch check agent identity or reject huddle placements. Migration/handoff wording and predicates corrected. |
| Terminal transport | `ws/gateway.ts` calls `assertLegacyRuntime` for ordinary streams, which rejects huddles. Runtime notification selection joins `terminal_placements`; it does not accidentally treat huddle owners as terminal attention sources. |
| Navigation/lifecycle | `sessionLifecycle`, `SessionActions`, `SessionTabActions`, `sessionTabRef` and `LocalPhonePane` already distinguish huddles; legacy Resume/terminal composer are excluded. CLI status and tab tooltip presentation corrected. |
| Window ownership | Shared close analysis, content capture, file-view retention and transfer/navigation helpers already hold huddle graph/layout drafts. The unavailable-project renderer was the missing consumer and is corrected here. |
| Trigger catalogue | Session lifecycle settings intentionally select agent/terminal sources; native completion and agent controls remain agent-specific. This audit does not widen those contracts into recursive huddle-to-huddle triggers. |

Verification: `test:windows:headless huddle-recovery` runs the existing real
window-transfer/reload fixture and adds unavailable-project graph/layout drafts.
It verifies both texts, local download, cancel/keep, grouped discard and preservation
of the unrelated file draft, with no host file or huddle mutations. This uses
headless Chromium and synthetic native bridges; no Electron window or daemon is
launched. Shared/daemon/CLI and web TypeScript, scoped lint, formatting and
semantic-token checks pass. CLI label and tooltip changes were source/type checked,
not separately exercised through a live CLI/hover acceptance run.

This is a scoped source audit, not proof of the full roadmap. The missing-placement
recovery gap discovered during this audit is addressed by the increment above.
Platform/provider/native-window acceptance remains open.

## Implemented: Start and run

Stopped huddles with a saved manual trigger now offer **Start and run** beside
Start. The review shows saved revision/worktree, variables, trigger and JSON input.
Both inputs are validated before starting. The frontend helper under
`web/features/huddle/execution/start-and-run.ts` composes existing Start, revision
review and Run requests under one pending mutation. It requires host 28.10's
revision-review support; older hosts retain their existing separate controls.
There is no new wire action, runtime capability, database change or lifecycle path.

After Start, the client requires a connected armed owner, the same session, and
an activation. Revision review must match that exact target and the submitted
saved digest/variables. Run uses the returned owner/generation/activation and a
single event id. Changes in connection credentials/transport at request boundaries
stop continuation. Successful Run opens the existing execution history.

Start arms automatic triggers before manual input is sent; the dialog explains
this. These steps are not a transaction. A failed/lost Start reply sends no manual
input; failed revision verification leaves the started graph for inspection. A
lost Run reply may represent accepted input. Errors identify the stage and retain
the existing observation requirement. There is no retry, reconnect queue, automatic
Stop/rollback or substitution of a newer activation. The shared pending state
prevents overlapping commands in this renderer throughout all three requests.

Verification: the existing headless execution flow passes the original lifecycle,
dirty-source, stale-source, history and narrow-layout checks plus combined success,
invalid input before Start, pending-state retention through Run, old-host gates,
lost Start/Run replies and an intervening interruption while revision inspection
is in flight. Inspection does not repeat either mutation. This uses the real
frontend with in-memory HTTP/runtime fixtures, not a production daemon or live
provider. Web TypeScript, scoped lint, formatting and semantic-token checks pass.
The existing backend Start/Run semantics are unchanged; real-host combined-action
acceptance remains part of the platform/provider matrix.

## Implemented: prompt previews

Prompt/Template settings now offer **Preview prompt** with local sample JSON.
The inspector uses `shared/huddle/templates/prompts/format.ts`; the existing SDK
asset generator also publishes that exact self-contained TypeScript as editable
`prompt.ts` in agent and Format text templates. Formatting semantics are unchanged:
`{{input}}` and own-field paths, JSON for nonstrings, no recursive interpolation,
missing-field errors and a 128 KiB UTF-8 prompt limit. Existing saved component
sources are not rewritten. No protocol or owner capability changes are required.

Previews use the current field text before Apply. Variable bindings use a labelled
text default, or a separately entered sample template when none exists. The host's
actual Start bindings are not fetched or inferred. Preview samples remain local
component state and do not enter source, saved settings, Run requests or agent
prompts. Custom script formatters may differ; the UI explains this and does not
execute project scripts to preview them.

Verification: the existing headless template-authoring flow passes nested values,
nonrecursive interpolation, missing fields, invalid JSON and multibyte output
limits, then continues through saving, feedback wiring and Open script/contract
without executing a huddle. Its stale global script count was replaced with checks
for the two installed nodes' actual entry files (the fixture also contains an
unreferenced script). The final run used an isolated UI-only Vite cache because
the pre-existing preview's stale Monaco dependencies failed to load. No production
daemon or native window was launched. The authoring-kit suite passes **8 checks**,
including standalone script type-checking; the existing formatter suite passes
**2 checks**. Shared/daemon/CLI and web types, scoped lint, generated asset drift
and semantic-token checks pass. Variable-bound preview branches are implemented
but were not separately exercised in the browser run.

## Implemented: creation starters

Application **28.27** adds optional `template: "manual" | "review-loop"` to the
existing inactive creation request. New huddle's shared starting-point selector,
CLI `create --request '{"template":"manual"}'` and MCP `huddle_create` use the same
host service. Omission retains blank creation; newer choices require a supporting
host. Runtime availability, profile/worktree authority, storage admission and
selected-release checks remain the existing creation gates. No owner is launched.

`shared/huddle/templates/graphs/` composes ordinary editable node templates into
a graph, layout, README and input fixture. Publication writes the graph manifest
last under its fresh random directory. Manual flow wires Run → Transform → Result.
Two-agent review uses Prompt/Review nodes, five-round feedback while complete is
false, a ten-turn limit and a Condition that forwards only approval to Result.
Both agent choices are deliberately unset and appear as missing-parameter
validation diagnostics until selected. Each node declares the chosen canonical
worktree; no account, agent or coordinator is created implicitly. The authoring
kit ships identical starter files with clearly replaceable id/worktree placeholders.
Generated Prompt/Review source now checks its required binding before attach,
which also makes those kit scripts pass strict standalone TypeScript checks.

Verification reuses the existing authoring, CLI, SDK and two-agent suites (**45
checks** across the selected files; the authoring/two-agent rerun passes **9** after
the generated binding fix). Inactive creation publishes the manual graph/layout/
fixture with no runtime binding. The existing two-agent case now runs the shipped
review starter through isolated provider owners and the normal operation bridge:
two exchanges, four consumed turns and exactly one approved Result. Both exact
conversation targets remain distinct. These are fake-provider processes, not live
provider acceptance. The authoring suite type-checks every bundled starter script.

The existing headless authoring flow selects Manual flow through the real
starting-point control, observes its Transform node and verifies the creation body,
then still copies and opens saved huddles without execution dispatch. Shared/daemon/
CLI and web types, scoped lint, generated SDK and semantic-token checks pass.
Real-provider/distinct-worktree and packaged/platform acceptance remain open.

## Implemented: independent saved-definition copies

Application **28.26** adds local/SSH `POST
/api/huddle/:profile/definitions/:id/duplicate` with explicit name, project/worktree
and reviewed `expected_digest`. New huddle's **Start from** selector, CLI
`pudl huddle duplicate` and MCP `huddle_duplicate` use that same service. Unsupported
hosts hide/refuse the action. Source selection retains its reviewed digest rather
than substituting refreshed data at dispatch; stale source requires another review.

`huddle/definitions/duplicate.ts` captures the full bounded ordinary UTF-8 source
tree, including layout, README, fixtures, unused components and empty directories.
It rechecks membership/content and the original root identity, rejects symlinks and
special files, and enforces 128 files/256 entries, 256 KiB/file and 4 MiB total.
The copied manifest changes only its id/name (and JSON formatting). Publication
checks its resulting size too, uses exclusive files/directories and writes the
manifest last. The shared allocator uses 16 random bytes and bounded collision
retries. Source/authority/storage/selected-runtime gates precede publication;
placement creation rechecks authority and selection after capture.

The result is a separate stopped placement in the same registered worktree. No
owner starts, no original runtime is changed, and no private history/cursors,
installation variable values or integration grants are copied. Literal resource
bindings remain as written and must be reviewed before Start. Later failures leave
published files discoverable; CLI/MCP/browser mutations do not retry lost replies.

Verification: the existing authoring/CLI suites pass **36 checks**, including one
real service/HTTP/CLI/MCP copy flow. It preserves captured scripts/dependencies,
layout, README, fixtures and empty directories; allocates distinct random definition
and placement ids; rejects old hosts, stale digests and symlinked files; and retains
one discoverable copy after a simulated lost reply without another request. All
placements remain exited and the runtime-binding table stays empty. The focused
copy case passes again after final layout/size guards.

The existing headless Chromium authoring check now verifies Create, Copy saved
huddle and Open through real UI components with in-memory HTTP. It asserts one
copy request with the selected digest/location, opens independent pane content,
and observes no start/run/resume dispatch. Shared/daemon/CLI
and web types, scoped lint, generated SDK and UI semantic-token checks pass.
Native/provider/SSH and packaged lifecycle acceptance remain separate gates.

## Implemented: editable flow-node catalogue

Application **28.25** adds `transform`, `format-text`, `condition`, `merge` and
`join` to the existing template installation request. The Add node catalogue
uses its existing per-template protocol gate and materialises ordinary local
contracts/scripts. Generated settings, source opening, drafts, Save and Apply
remain shared with other nodes. Implementations live under
`shared/huddle/templates/flow/`; the authoring kit publishes the identical files.

Transform starts as an editable identity mapping. Format text shares the agent
prompt formatter and 128 KiB bound. Condition compares a declared own-property
path with a JSON value without coercion; it emits exactly one optional completion
output. Missing fields fail instead of selecting the negative branch. Merge
uses `any` activation and forwards each alternative independently; Join uses
`all` and returns `{left,right}` only for the same execution/activation. Neither
node invents a latest-value cache, crosses executions or resets feedback budgets.
No runtime capability, agent operation or database change is added.

Verification: the shipped `examples/flow.json` is installed through the production
template installer, captured with normal source validation and executed by the
real scheduler/script workers. True and false inputs each produce one merged and
joined result with their own original/formatted values; missing decision data
fails without a downstream result. The existing authoring suite type-checks all
bundled templates against generated SDK types and exercises existing adapters.
Both focused files pass (**9 checks**). This establishes local template/routing
behaviour, not native-provider or interactive window acceptance. See the
[flow guide](../../../guides/huddle/flow.md) for settings and a runnable example.
