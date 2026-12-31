# §§9–10 · IDE and agent authoring

[Back to huddle](README.md)

## 9. Huddle IDE and ordinary windows

The IDE is normal workspace content. Add a `huddle` tab reference bound to its
placement, with preview/pin semantics, split panes, tab drag, detached windows,
docking, project windows, named layouts and restoration. A view change never
creates another runtime, trigger subscription or pending prompt. Browser panes
work without Electron; native window features use the existing desktop bridge.

Extend tab identity/key helpers, layout traversal, session-to-project lookup,
project extraction/return, transfer planning, view-state capture, dirty-buffer
review and missing-resource recovery together. Current helpers often assume
every non-editor tab is a terminal; audit those assumptions. Preserve unique
pane/view identities and existing staged handoff/rollback semantics. Native
shell code handles windows only; graph execution remains on the selected host.

The initial IDE contains:

- A quiet canvas with movable node islands, labelled input/output sockets,
  directional wires, zoom/pan, fit selection and a searchable add-node action.
- A compact action tray for Validate, Apply, Start/Run and lifecycle controls,
  showing the active revision and meaningful status without duplicate indicators.
- A node inspector opened by selection, with generated parameter controls,
  resolved-binding previews and an **Open script** action. Bundled nodes expose
  readable source; **Make local copy** creates an editable project component.
  Editing source uses Monaco and the existing draft/conflict system.
  The local binding preview is implemented: sample variables resolve current draft
  settings through the shared validator without executing modules. Resource selectors
  still require host activation; Active revision shows captured runtime bindings.
  Built-in local copies are implemented on application 28.30: ordinary draft
  edits retain node identity/settings/wires. Trigger copies declare a pinned
  hostTrigger and use HuddleNode to adapt each admitted event, preserving existing
  host source observation/cursors; runtime hostTriggerScripts-1 gates execution.
  Source and Result adapters also ship in the authoring kit. Native/provider
  acceptance remains part of the overall phase gates.
- An execution inspector for trigger input, node state, bounded input/output,
  exact agent/session links, errors, delivery receipts and recovery choices.
  Definition selection and viewing a historical execution are separate modes.
  Application 28.32 adds exact recorded agent-session links to live/retained
  operation history, with worktree/runtime details and no lifecycle mutation.
  Application 28.33 adds explicit original trigger-input inspection from retained
  execution/inbox records, shared with CLI/MCP and available after Stop.
- Keyboard-accessible add/connect/disconnect/select/move/delete operations,
  undo/redo for graph edits, and a list/inspector alternative to precise wire
  dragging. Graph undo never undoes an external action already executed.

Use existing surface, tray, field, menu and motion primitives. Nodes may be
floating islands, with restrained outlines only where those islands need
definition. Settings are aligned text and controls with breathing room, not
boxes inside boxes. Match editor typography and host-accent selection; preserve
explicit node colours independently of semantic error/status colours. Custom
colours and icons reuse the existing pickers/catalogue, with readable theme
fallbacks and labels so meaning never relies on colour alone.

Hover changes fill and cursor immediately, never border thickness. Support
keyboard focus and coarse pointers without hover-only essentials. Connections
can use restrained theme colours and labels; no permanent flashing traffic or
idle wire animation. Respect reduced motion. No heavy grid by default; an optional
subtle alignment aid must use theme tokens. Large graphs need viewport culling,
bounded output rendering and measurement before adding a graph library. Choose
the canvas implementation in the UI phase based on accessibility, integration,
licence and performance; no library is selected by this roadmap.

Graph edits from two windows or an agent share a document revision and explicit
conflict handling, not last-writer-wins replacement. Closing a dirty huddle view
uses normal save/discard/cancel review; quitting preserves recoverable drafts.
Closing a saved view leaves execution alone. Missing sources show retained active
revision/history and recovery actions rather than a blank editor.

## 10. Agents authoring huddles

Implemented first increment: **Edit with agent** starts an ordinary managed
session using an explicitly selected logged-in account in the current profile,
joined to the huddle's exact worktree. The initial prompt contains the definition
directory, application protocol, task and bundled `puddle-huddle` skill. The skill
is supplied as context for every provider; no personal skill installation is
assumed or overwritten. Local dirty source/conflicts block launch. Saving and
agent completion remain separate from graph activation. See the
[authoring guide](../../guides/huddle/authoring.md) and [acceptance](../../acceptance/huddle/README.md).
Source discovery/inspection/validation now share the inactive host API through
`pudl huddle list|inspect|validate` and `huddle_list|inspect|validate` MCP tools.
They require explicit project/worktree scope on the selected host and never
evaluate modules or create a runtime. Validation reports source diagnostics and
a digest; it is not live execution admission. Inactive create/open and core
runtime/start/apply/run/interrupt/resume/stop/history/readout-observation tools
now reuse the same host services, exact reviewed source digests and owner targets.
Failed mutations are observation-only until the user decides a next action; no
tool implicitly refreshes targets or retries. `pudl huddle authoring [asset-path]`
and `huddle_authoring` now expose a client-bundled kit: structural JSON Schemas,
generated wrapper types, editable transform/pull-feed/report components, example
graphs and fake fixtures. Kit reads need no host or source mutation; the reported
client protocol is not target-host capability evidence. Real-provider authoring,
richer integrations remain unfinished. Application 28.23 adds private host
integration grants and secret parameter references, checked at activation and
worker startup with redacted diagnostics. Host configuration is edited directly;
existing workers retain values until interrupted/stopped. Recorded revisions are
now inspectable through 28.13 without a connected owner.

Let users select any eligible account in the current profile to create or modify
a huddle through an ordinary managed agent. The authoring agent is distinct from
agents used by the graph. Keep provider/version capability checks and permission
gates; unavailable selected accounts fail without charging another account.

Ship a huddle authoring guide, a huddle-specific skill, JSON Schemas, wrapper
types, small examples and trigger/readout templates. Agent instructions should
explain the directory map, worktree declarations, port contracts, operation
identity, feedback budgets, validation and the difference between saving and
activating. Use existing adapter-owned skill/onboarding mechanisms where they
fit, with an explicit installation/binding design; do not silently overwrite
users' skills or assume every provider supports identical discovery.

Expose discovery, validate, inspect/diff, activate and lifecycle operations through
shared host services, then CLI/MCP entry points. The implemented source syntax is
`pudl huddle validate <id> --project <id> --worktree <absolute-host-root>`;
this replaces the proposed directory-only form. Core runtime controls are exposed
with `--request JSON` (MCP: `{session_id, request}`). Placement observation and
archive/unarchive are also available through CLI/MCP, reusing normal session
lifecycle after a host-side profile/kind check. Archive stops the current owner;
unarchive leaves the placement stopped. Application 28.10 adds `revision` and
`diff` tools: an explicit owner target, reviewed saved digest for comparison and
optional source/contract entry selection. The IDE includes Active revision and
shows this comparison before Apply; it never substitutes a newer digest.
Validation returns stable node/port/path diagnostics and, on 28.31+, supports
selected JSON fixture files with node input/parameter/output/event samples,
using runtime contract validators without arming live triggers or contacting providers. Source
inspection must not evaluate custom modules. Executing component tests is a
separate trusted-code action with fake event/readout fixtures.
The client kit now ships that separate runner in `testing/`, using production
wrappers and captured imports with ordered fake fetch/agent replies and one bounded
child per case. See [the executable fixture guide](../../guides/huddle/testing.md).
This covers component behavior; real-provider authoring acceptance remains required.

An IDE authoring action supplies the exact definition directory/worktree and task
to the selected agent. The agent edits ordinary project files; the IDE observes
those edits and presents validation/diff. Saving files or receiving an agent's
success claim never activates code. Activation requires explicit user intent or
an already-authorised automation policy. Generated scripts inherit no broader
authority than other trusted project scripts, and authoring does not automatically
enable nested delegation, cross-profile access or unlimited agent budgets.
