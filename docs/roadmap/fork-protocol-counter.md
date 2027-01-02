# Design: a second protocol counter for fork features

Written 2027-01-01 and revised the same day after two adversarial reviews (see the last section).
Built on 2027-01-02 in the six commits of section 7. Where the build differs from this text is in
"Deviations while building" at the end, and the runs are in `docs/acceptance/integration.md`,
section "Fork protocol counter". Every file:line below was read at integration `dbf73f32` unless
another commit is named. Claims marked "inferred" were not read in code.

## 1. Summary

The application protocol's minor comes to mean official features only. It equals the highest
official minor merged, 28.46 today, and later merges take official's minors unchanged. Fork
features move to a separate monotonic fork counter, `FORK_PROTOCOL_VERSION`, reported as an
optional `protocol.fork` field wherever a peer reads the application protocol, and as an optional
field of `FORK_CAPABILITIES.json` for offline readers of an installed release. Fork feature n keeps
its number: the floor that reads `28.86` today becomes fork 86, so the mapping table is the
identity for 47 to 120 and the introduction itself takes fork 121. A peer that reports no fork
field is read by a small fixed legacy rule that uses its release version to recognise the
pre-merge test builds. Readers normalise the peer once, where they parse it, and official gates
fail safe on a peer that was not normalised. The runtime protocol keeps its present scheme until the next official
runtime minor. Recommended timing: before the first merged test build (0.6.1000) is made, so that
no build reporting 28.119 or 28.120 is ever installed.

## 2. The state, confirmed and corrected

Confirmed:

- `PROTOCOL_VERSION = { major: 28, minor: 120 }` at `packages/shared/src/protocol.ts:550`.
  `supportsApplicationFeature` at `protocol.ts:553-564` requires the same major, calls the fork seam
  and compares minors.
- The seam is `forkPeerLacksUpstreamFeature` in `packages/shared/src/fork/application-gap.ts:20-29`.
  A peer at 28.47 to 28.118 holds none of official 37 to 46, a peer at 28.119 holds 37 only
  (`application-gap.ts:9-17`).
- Official head `ef870991` is an ancestor of integration and reports 28.46
  (`ef870991:packages/shared/src/protocol.ts:401`) and runtime 1.3
  (`ef870991:packages/shared/src/runtime/protocol.ts:10`).
- Runtime protocol 1.4 at `packages/shared/src/runtime/protocol.ts:18`. The one fork-shifted
  runtime floor is `COMMAND_ARGS_RUNTIME = 1.4` at `daemon/src/runtime/lifecycle/command-flags.ts:10`,
  compared at `:26`.
- The database keeps two counters (upstream-merge.md 1.1). `RELEASE_PROTOCOLS` holds official
  releases only, 0.0.1 to 0.6.4, with 0.6.4 at 28.46 (`cli/src/lib/installation/component-versions.ts:59-205`,
  `:204`). Official 0.5.0 to 0.5.13 report 26.22 to 28.37 (`:186-199`).
- The launcher handshake compares majors only (`cli/src/lib/connection/handshake.ts:12-19`). So did
  the pre-merge fork (`ae326d29:packages/cli/src/lib/connection/handshake.ts:12-19`).
- The fork's main `ae326d29` reports 28.109 in the old numbering and package version 0.5.11.

Corrected:

- The installed pre-merge test builds reported the old numbers, not 28.47 to 28.118. The 0.5.11
  and 0.5.12 development archives at `c6c4fca7` report 28.63, 0.5.12 at `ca29c2af` reports 28.68,
  and 0.5.29 at `c99cf608` reports 28.109 (each read at `packages/shared/src/protocol.ts` of that
  commit). None was built after the move of 2026-12-30. The comment at `application-gap.ts:4-5`
  says otherwise. The band 47 to 118 still covers them, reading each ten below its real level.
- `FORK_CAPABILITIES.json` carries only the database pair (`shared/src/installation/fork-capabilities.ts:18-25`,
  written by `daemon/src/db/fork/compare.ts:69-75`). It holds no protocol today.
- The daemon never gates behaviour on a client's application protocol except the 25.10
  interruption consent (`daemon/src/updates/coordinator.ts:184-185`). No daemon, connector or desktop
  source names a `*_FEATURE` floor (git grep, no hits). One daemon site reaches a fork floor
  indirectly: the Windows supervisor calls `requestHostShutdown` with `PROTOCOL_VERSION`
  (`daemon/src/supervision/windows/daemon.ts:365-366`), which gates on `HOST_SHUTDOWN_INTRODUCED`
  (fork 72). Every other fork floor is read by a client: web, CLI, or `shared/src/node`.
- The fork floors in `shared/src/api/huddle/` (99, 101, 103 and others) are defined but no gate in
  product source calls them. They still move through the table.
- Nothing orders builds by application minor. Every other minor comparison is either an official
  floor at 25.x or below, or an exact identity match within one build's own metadata (listed in 5.1).

Not verified in code: that merged 28.119 and 28.120 builds exist only in tests and harnesses
(`docs/acceptance/integration.md:3011` and `:3042` say so), and that the owner's everyday Windows
machine runs protocol 25.7.

## 3. The problem

- Every merge that brings official minors 47 and above collides with the fork's 47 to 120. Each
  such merge would need another move of about 1,300 sites and another gap rule.
- Until then an official client newer than our merge reads our 28.120 as holding official features
  we lack. Example: an official remote app at 28.50 reaching our daemon through the connector, which
  forwards the daemon's version unchanged apart from its own booleans
  (`connector/src/upstream.ts:212-238`).
- One number cannot describe two independent feature sets to a peer that compares
  `minor >= floor`. Only a second number fixes both problems.

## 4. Resolved decisions

Each marked "overrulable" is a real choice the owner may change.

- D1 (overrulable). Build it, and land it before the first merged test build 0.6.1000 is made.
  Then no 28.119 or 28.120 build ever reaches a host. Waiting makes 0.6.1000 a legacy build that
  the rules in D5 must also cover.
- D2 (overrulable). Identity numbering: fork n is what `28.n` meant for n from 47 to 120. Floors,
  comments and records keep their numbers and change only their axis. Fork numbers 1 to 46 are
  never used. The alternative, compact numbering from 1, rewrites every number a third time.
- D3 (overrulable). On the wire the counter is `protocol.fork`, inside the protocol object of the
  version response. Every place that already passes `version.protocol` then carries it, including
  host control `inspection` and `authority` messages, which embed `versionResponseSchema`
  (`shared/src/api/connection/connection-auth.ts:73-78`, `:86-93`). That object is not strict
  (`api/connection/version.ts:13-16`), so older readers, official ones included, strip the field
  (`ef870991:packages/shared/src/api/connection/version.ts`, same shape). A top-level
  `fork_protocol` is the alternative. It needs new plumbing wherever only `protocol` travels.
- D4 (overrulable). For offline readers the counter is an optional `protocol: { fork }` object in
  `FORK_CAPABILITIES.json`, keeping `format: 1`. That file already binds itself to
  `HOST_CAPABILITIES.json` by `version` (`shared/src/node/installation/capabilities.ts:86-101`), so a
  read that mixes two releases after a concurrent selector change is detected. Its only strict
  readers are merged builds at 28.119 and 28.120, which are installed nowhere (the readers are
  listed in 5.3). From N on the reader is no longer strict at the outer level or inside `protocol`:
  it drops unknown keys and still checks the version binding. `database` stays strict, because an
  unknown database field would mean a third migration track. So later fields of this file are
  additive and never block an update again, and a breaking change needs `format: 2`. A plain
  `FORK_PROTOCOL` text file is the alternative. It has no version binding.
- D5 (overrulable). Legacy reading of a peer that reports no fork field, in
  `shared/src/fork/legacy.ts`, replacing `application-gap.ts`:
  - major other than 28: official as reported, fork 0.
  - major 28, release version 0.5.x, minor 38 or above: a pre-merge fork build, because official
    0.5.x never passed 28.37 (`component-versions.ts:186-199`) and official never returns to 0.5.x.
    Official minor 36, fork equal to the reported minor. This is today's reading and stays ten
    below the build's real level. It also fixes the risk recorded in upstream-merge.md 2.3 for
    early builds at old 38 to 46.
  - major 28, minor 119: official minor 36, fork 0. Every 28.119 build (from the move to the first
    merge) lacks some of official 37 to 46. Retired by a tripwire test once `PROTOCOL_VERSION.minor`
    reaches 119.
  - major 28, minor 120: official minor 46, fork 0. Merged 28.120 builds hold official 37 to 46 and
    nothing above (`application-gap.ts:5-7`). Without this rule a later build N', which has merged
    official 47 or above, would read a 28.120 daemon as holding official 47 to 120. Retired by its
    own tripwire once `PROTOCOL_VERSION.minor` reaches 120.
  - anything else: official as reported, fork 0. This covers official builds old and future.

  The two merged rules read fork 0, not 119 or 120, although both builds hold fork features up to
  their minor. A future official build at 28.119 or 28.120 that arrives before we merge it would
  otherwise be asked for fork features it lacks. Fork 0 only hides features (a degrade), and no
  merged build is installed anywhere if D1 holds.
- D6. The fork counter is monotonic and never resets. A fork floor needs the same application major
  as the client (the handshake already guarantees it) and `peer.fork >= floor`. A later official
  major keeps the fork's numbers, reviewed at that merge.
- D7 (overrulable). The introduction is itself a fork wire change and takes fork 121. It means:
  the optional `protocol.fork` field, the application minor returning to official's 46, and the
  optional `protocol` of `FORK_CAPABILITIES.json`.
- D8. The application minor drops from 120 to 46 without a major bump. PROTOCOL.md treats a minor
  as additive only, and the drop is allowed here because 28.46 plus fork 121 names a superset of what
  28.120 named, and no code orders builds by application minor (5.1, 5.3).
- D9. Stage receipts, update approval fingerprints, the `frontend` field of host update commands,
  identity matches, the `PROTOCOL` file and the `puddled --version` line stay application only.
  The fork counter is a function of the tree, and the tree is already pinned by `version` and
  `tree_sha256` (`shared/src/installation/stage.ts:5-28`).
- D10. The runtime protocol waits for the next official runtime minor (5.4).
- D11 (overrulable). Code comments and test titles change `28.n` to `fork n` for fork minors.
  Records in `docs/acceptance/`, `docs/reports/` and `docs/roadmap/` keep their text and gain one
  dated line near their top: from this change, application 28.n for n from 47 to 120 reads as fork n.
  Archived changelogs are untouched.
- D12 (overrulable). Display only: the desktop About panel and `puddle --version` show the fork
  counter beside the protocol.
- D13 (revised after review). Normalise at the reader, fail safe at the gate.
  - The wire schema stays raw. `versionResponseSchema` gains only the optional `fork`. Identity
    checks compare raw numbers with a release's own metadata (`update-authority.ts:40-44` and
    `:104-113`, `daemon/src/updates/verification/adoption.ts:109` and `:138-143`). A normalising
    transform inside the schema would make them compare a normalised 36 with a `PROTOCOL` file
    that says 109, for example when an N worker adopts a PM candidate.
  - `readPeerVersion(raw)` returns the same response with `protocol` replaced by a `PeerProtocol`:
    `minor` is the normalised official minor and `fork` is always present (0 for official builds).
    It is idempotent, because an object that carries `fork` keeps its minor.
  - Every reader that feeds a gate calls it once, where it parses (the list is in 5.1). Raw readers
    stay only on an allow-list: identity checks, the connector relay and host inspection, whose
    result feeds majors and identity.
  - `supportsApplicationFeature` keeps official's signature, so 17 of the 19 official
    byte-identical files that call it stay unchanged and the other two change only their parse
    line (5.1). It fails safe: an official floor at 28.37 or above is
    unsupported for a peer object with no `fork` key, because such an object was never normalised.
    37 is fixed for good. It is the first official minor a pre-merge build lacks, and every 28.x
    build that reports a minor of 36 or more holds official 1 to 36, so raw peers are safe below it.
    Later merges change nothing here.
  - `supportsForkFeature` takes a `PeerProtocol` with a required `fork`. The wire type has it
    optional and `PROTOCOL_VERSION` lacks it, so passing either fails typecheck.
  - The floor check of 5.7 lists every version reader and fails on one that is neither normalised
    nor on the raw allow-list, and on any raw `minor` comparison with a literal of 37 or above.

## 5. Mechanism per requirement

### 5.1 C1: the application number means official features only

New module `packages/shared/src/fork/protocol.ts`, exported through the package entry:

- `FORK_PROTOCOL_VERSION = 121`.
- `ForkFeature`, an object `{ fork: number }`, and `PeerProtocol`, an object
  `{ major, minor, fork }` with all three required.
- `SELF_PROTOCOL`, this build as a peer: `PROTOCOL_VERSION` plus `fork: FORK_PROTOCOL_VERSION`.
- `peerProtocol(version, reported)` applies D5 and returns a `PeerProtocol`. An explicit field wins.
- `readPeerVersion(response)`: the response with `protocol` replaced by `peerProtocol(...)`.
- `supportsForkFeature(peer, floor, client = SELF_PROTOCOL)`: false for a missing peer or another
  major, else `peer.fork >= floor.fork`.
- `daemonVersionResponse(version)`: `{ version, protocol: { ...PROTOCOL_VERSION, fork } }`.

`supportsApplicationFeature` (`protocol.ts:553-564`) keeps its signature, loses its seam call and
gains the fail-safe of D13. `application-gap.ts` is deleted, its logic now in D5.
`PROTOCOL_VERSION` becomes `{ major: 28, minor: 46 }`.

Readers that normalise, because a gate reads what they return:

- Web `['version']`: one shared fetcher replaces `queries.ts:408` and
  `use-waiting-notifications.ts:274`, which both use `api<VersionResponse>` without parsing. Every
  web gate fed by `useDaemonVersion()` then gets a normalised peer, including the official
  byte-identical ones (for example `huddle/execution/queries.ts:15-33`,
  `windows/arrangements/use-catalogue-layouts.ts:26-28`).
- CLI `DaemonClient.version()` (`cli/src/lib/connection/daemon-client.ts:57`), which feeds
  `verifyDaemonVersion` and then puddlang and huddle clients (`cli/src/puddlang/client.ts:115`,
  `cli/src/huddle/client.ts:34-43`).
- Host control (`shared/src/node/host-control.ts:129`, set at `:428`): `version` stays raw for
  identity, a new `peer` holds the normalised copy, and its gates (`:211`, `:282`, `:403-405`) and
  the Shut down engine (`cli/src/lib/host/shutdown/engine.ts:126`) read `peer`.
- Remote app and host update reads: `remote/HostProjects.tsx:70`, `remote/image-upload.ts:62`,
  `remote/push-notifications.ts:34`, `host-updates/queries.ts:33`, `host-updates/transport.ts:32`.

Readers that stay raw, on the allow-list of the floor check: `update-authority.ts:27` and
`daemon/src/updates/verification/adoption.ts:109` (identity), `connector/src/upstream.ts:213` (a
relay, same release as its daemon, floors 22.4 and 28.35 only), `cli/src/lib/auth/host-inspection.ts:55`
(majors in the handshake, identity in host updates, and the 25.7 floor at
`cli/src/lib/installation/upgrade.ts:66-68`). Every raw `minor` comparison in product source today
uses a floor of 28.35 or below (`upstream.ts:218-235`, `use-waiting-notifications.ts:278-281`,
`settings/sections/host.tsx:70`, `cli/src/cli/management/updates.ts:49-50`, `upgrade.ts:66-68`), which
every 28.x build holds, so none of them needs a change.

Cost in official byte-identical files. Six readers change one line each: `daemon-client.ts`,
`HostProjects.tsx`, `image-upload.ts`, `push-notifications.ts`, `host-updates/queries.ts` and
`host-updates/transport.ts`. `version.ts`, `routes/version.ts` and `desktop/src/main.ts` change for
the field and the About panel. Of the 19 byte-identical files that call `supportsApplicationFeature`
(`git diff --quiet ef870991 HEAD` on each), 17 stay as they are: the five CLI huddle and puddlang
clients, `editor/buffers/use-buffer-transport.ts`, ten huddle web files and
`windows/arrangements/use-catalogue-layouts.ts`. The other two, `remote/HostProjects.tsx` and
`host-updates/transport.ts`, change only their parse line, counted above. At a later merge a new
official gate call needs no edit when its peer comes from a normalised reader. A new official
version reader fails the floor check until it is normalised or allow-listed.

Every place a peer learns the other side's protocol, and what changes there:

| Place | Where | Change |
| --- | --- | --- |
| HTTP `GET /api/version` | `daemon/src/http/routes/version.ts:5-8` | `daemonVersionResponse` |
| Host control `inspection` and `authority` | `daemon/src/daemon.ts:1326-1329`, `security/control.ts:79`, schema `connection-auth.ts:73-93` | `daemonVersionResponse`, schema field via `versionResponseSchema`. The `controlInfo` type at `daemon.ts:293` (`typeof PROTOCOL_VERSION`) widens to hold `fork` |
| Version schema | `shared/src/api/connection/version.ts:13-16` | optional `fork`, non-negative safe integer |
| Launcher handshake | `cli/src/lib/connection/handshake.ts:12-19`, `:52-67` | none, majors only |
| CLI host inspection | `cli/src/lib/auth/host-inspection.ts:55` | none, schema carries the field |
| CLI host control gates | `shared/src/node/host-control.ts:211`, `:282`, `:403-405`, `cli/src/lib/host/shutdown/engine.ts:126` | raw `version` kept for identity, gates read the normalised `peer`, major check unchanged |
| Host control Shut down | `shared/src/node/control/shutdown.ts:52`, caller `daemon/src/supervision/windows/daemon.ts:365-366` | `peer` becomes a `PeerProtocol`, the supervisor passes `SELF_PROTOCOL` |
| Connector version relay | `connector/src/upstream.ts:212-238` | none, the spread keeps `protocol.fork` |
| Connector inspection | `connector/src/host/inspection.ts:20-29`, checked at `daemon/src/updates/preflight/connector.ts:121-126` | none, application only |
| Remote transport and admin | `REMOTE_PROTOCOL_VERSION = 5` | none |
| WebSocket | no application hello exists (`remote/protocol.ts:115` and `runtime/protocol.ts:505` carry other protocols) | none |
| Web version query | `web/src/lib/queries/queries.ts:405-411`, second fetcher `features/shell/use-waiting-notifications.ts:273`, cache read `lib/queries/worktree-queries.ts:151` | one shared normalising fetcher for the `['version']` key |
| Web protocol type | `web/src/lib/transport/protocol-support.ts:14` | `Protocol` becomes `PeerProtocol \| undefined` |
| Remote app version reads | `web/src/features/remote/HostProjects.tsx:70`, `image-upload.ts:62`, `push-notifications.ts:34`, `host-updates/queries.ts:33`, `host-updates/transport.ts:32` | `readPeerVersion` at the parse, one line each |
| Desktop shell | `desktop/src/main.ts:1345-1355` | About shows the fork counter. `desktop-install.json` keeps application only |
| Release metadata, offline gates | `cli/src/lib/host/shutdown/helper.ts:65-68`, `:85-89`, `cli/src/lib/installation/host/purge.ts:55` | read `FORK_CAPABILITIES.json` beside `HOST_CAPABILITIES.json`, normalise with the release version |
| Release metadata, writer | `daemon/src/db/fork/compare.ts:69-75`, `scripts/build-tarball.mjs:373-382` | `--fork-capabilities` adds `protocol.fork` |
| Release metadata, readers | `shared/src/installation/fork-capabilities.ts:18-25`, `shared/src/node/installation/capabilities.ts:89-101`, daemon `db/fork/release.ts:14-28` (called from `host/startup/huddles.ts:48`, `updates/preflight/compatibility.ts:122`, `recovery/restart/claim.ts:74`, `recovery/shutdown.ts:50`, `worker/execute.ts:45`), Windows CLI `cli/src/lib/installation/windows/upgrade-steps.ts:323-331` | accept the optional `protocol`, drop unknown keys from N on (D4), version binding unchanged |
| `PROTOCOL` file and smoke lines | `scripts/build-tarball.mjs:100-106`, `:357`, `scripts/install.sh:291-305`, `cli/src/lib/installation/windows/smoke.ts:50-58`, `daemon/src/index.ts:51-55` | unchanged, must stay `major.minor` |
| Stage receipts | `scripts/install.sh:465-475`, `shared/src/node/installation/windows/receipt.ts:179-193`, strict `stage.ts:17-22` | unchanged |
| Update approval and identity | `shared/src/node/control/update-authority.ts:40-44`, `:104-113`, `daemon/src/updates/verification/adoption.ts:138-143`, `updates/checkpoints/adoption.ts:117-118`, `checkpoints/compatibility.ts:26-30` | unchanged, exact application matches |
| `frontend` in update commands | strict `shared/src/api/connection/host-updates.ts:48`, `:55`, senders `cli/src/lib/host/updates/frontend.ts:171`, `installation/host/apply.ts:95`, `:132`, `daemon/src/updates/remote/control.ts:92` | unchanged, must never carry `fork` |
| Preflight frontend check | `daemon/src/updates/preflight/compatibility.ts:129` | unchanged, majors only |
| CLI inventory | `cli/src/lib/installation/component-versions.ts:226`, `:300-309`, `:424` | display adds the fork counter |
| CLI own inventory entry | `cli/src/lib/installation/component-versions.ts:332` | display adds the fork counter (D12) |
| Connector `--version` line | `connector/src/index.ts:26-28` | unchanged, application only. Older installed clients parse this line for its markers (comment at `:25`), so nothing is appended |
| Huddle authoring kit | `shared/src/huddle/authoring/bundle.ts:264`, text at `guide.ts:114`, `:118`, `:122` | metadata unchanged, text says "fork protocol n" |
| Source builds | `cli/src/lib/installation/source/build.ts:115` | unchanged, regex still matches |
| Catalogue ordering | `daemon/src/updates/catalogue/inventory.ts:58-64` | unchanged, runtime display order only |

### 5.2 C2: every fork floor through one mapping table

The table lives in `packages/shared/src/fork/floors.ts` as data: each entry holds the fork number,
the application number it replaces (identity for 47 to 120) and the phrase of its comment line.
It replaces the copy in `shared/test/fork-protocol-floors.test.ts:10-84`. Each floor constant stays
beside its feature and changes from `{ major: 28, minor: n }` to `{ fork: n }`. Each gate call
changes from `supportsApplicationFeature` to `supportsForkFeature`.

Sites found at `dbf73f32`, outside `docs/` and archived changelogs:

- Floor objects `major: 28, minor: n` with n from 47 to 120, split lines included: 206 in 109 files.
  Product source 54: `shared/src` 33 (one is `PROTOCOL_VERSION` itself at `protocol.ts:550`),
  `web/src` 21. Tests 152: `shared/test` 67, `web/test` 73, `cli/test` 11, `daemon/test` 1.
  One is split over lines (`web/src/features/terminal/Terminal.tsx:321-322`). Three lines hold two
  objects each (`cli/test/host/shutdown/helper.test.ts:129`, `shared/test/login-watch.test.ts:37` and
  `:40`), so the 202 single-line matching lines hold 205 objects, and 205 plus 1 split is 206.
  One more object names the major indirectly: `{ major: PROTOCOL_VERSION.major, minor: 67 }` at
  `web/test/host-shutdown/model.test.ts:534`, which is not in the 206.
- Gate calls: 104 `supportsApplicationFeature` calls outside `protocol.ts`. 37 name a fork floor,
  listed below, plus `web/src/features/peers/peer-view.ts:44`, which takes the `PEER_*` floors
  it imports at `:10-17`. 63 name an official floor, and 3 compute an official floor
  (`cli/src/lib/host/updates/frontend.ts:42`, `web/src/features/huddle/documents/templates.ts:19`,
  `web/src/features/huddle/execution/HistoryDialog.tsx:246`).
- `28.n` text with n from 47 to 120: 1,090 matches in 420 files. By area: `shared/src` 283,
  `web/src` 201, `daemon/src` 185, `cli/src` 20, `connector/src` 7, `web/plugins` 1, `web/test` 146,
  `shared/test` 118, `daemon/test` 86, `connector/test` 26, `cli/test` 17. Only 160 lines are not
  comment lines: 3 in product source (`shared/src/huddle/authoring/guide.ts:114`, `:118`, `:122`)
  and 157 in tests (Appendix B). Among them are Windows release fixtures that write `PROTOCOL` as
  `28.72` and expect `(protocol 28.72)` (`cli/test/helpers/windows-archive.ts:33`, `:53`, `:78`,
  `cli/test/installation/windows-installer-units.test.ts:126-173`). They become 28.46 with fork 72
  in `FORK_CAPABILITIES.json`.
- `_MINOR` constants: 1 (`web/test/dev/history-skill.mjs:12`, `FEATURE_MINOR = 94`).
- Built versions `28.${`: 5 (`shared/test/fork-protocol-floors.test.ts:115`, `:158` twice, `:166`,
  `web/test/dev/history-skill.mjs:144`).
- Relative `PROTOCOL_VERSION.minor` plus or minus: 1 (`shared/test/control/update-authority.test.ts:174`,
  an identity test that stays valid).
- Relative floors `X.minor` plus or minus a number: 22 lines in 13 files (Appendix C). 4 are in
  product source, the old-host answers of the UI preview, which spread `...version` and replace
  `protocol` with a fork feature minus one: `web/src/dev/preview/continued-chat.ts:213`,
  `conversation.ts:96`, `history-continue.ts:130` and `project-memory.ts:324`, served by
  `preview/requests.ts:235-242`. They become `{ ...SELF_PROTOCOL, fork: FEATURE.fork - 1 }`. One line,
  `daemon/test/runtime/lifecycle/agent-capabilities.test.ts:70`, is an identity test that stays.
  Floor property reads `[A-Z_]+(FEATURE|INTRODUCED).(minor|major)`: 23 lines in 10 files, mostly
  the same lines. Typecheck finds these, because `{ fork: n }` has no `minor`.
- Version response producers: fixtures and seeds that build a peer from `PROTOCOL_VERSION` or a bare
  minor (Appendix C). `protocol: PROTOCOL_VERSION`: 41 lines in 35 files, 6 in product source
  (`daemon/src/http/routes/version.ts:7`, `daemon/src/daemon.ts:1328`, `web/src/dev/preview/data.ts:82`,
  `desktop/src/main.ts:1354`, `cli/src/lib/installation/component-versions.ts:332`,
  `daemon/src/updates/checkpoints/adoption.ts:141`). `...PROTOCOL_VERSION`: 4 lines, including the
  CLI helpers `cli/test/helpers/frontend-shutdown.ts:239` and `frontend-updates.ts:106` that take a
  bare `minor` override (called with `{ minor: 66 }` at `cli/test/host/shutdown/engine.test.ts:472`).
  `setQueryData(['version'], ...)` seeds that skip the fetcher: 9 lines in 8 files. None of these is
  a floor, and typecheck does not see them: after the switch a positive case reads official 46
  and fork 0, and an "older daemon" case still passes for the wrong reason. Each moves to one test
  helper, `versionFixture({ fork, official })`, built on `daemonVersionResponse`, or to
  `SELF_PROTOCOL`. Identity tests (`update-authority.test.ts`, `checkpoints/adoption.test.ts`) and
  the three product identity and display sites keep `PROTOCOL_VERSION` on the allow-list.
  `data.ts:82` gains the fork field, or the UI preview hides every fork feature.
- `preview/peers.ts:153` and `preview/shutdown.ts:291` hold floors already counted above.

Fork floor constants in product source (the 53 besides `PROTOCOL_VERSION`):
`shared/src/api/agents/launch-options.ts:37` (113), `api/artifacts.ts:78` (98),
`api/connection/connection-auth.ts:49` (72), `api/connection/host-shutdown.ts:7` (67) and `:14` (74),
`api/history/agent.ts:23` (93), `archive.ts:23` (88), `continue.ts:24` (95) and `:299` (96),
`imports.ts:14` (87), `resolve.ts:25` (90), `search.ts:21` (89), `skill.ts:11` (94),
`api/huddle/definitions.ts:95` (101), `folder-trust.ts:11` (99), `runs.ts:11` (103),
`skip-permissions.ts:10` (100), `spawn-options.ts:10` (107), `api/peers/asks.ts:24` (109), `:74` (112)
and `:77` (115), `peers/control.ts:10` (110), `move.ts:32` (117) and `:101` (118), `read.ts:28` (106)
and `:34` (114), `relay.ts:14` (111), `start.ts:19` (108), `takeover.ts:10` (116),
`api/profiles.ts:146` (105), `api/workspace/memory.ts:17` (97), `workspace/repos.ts:85` (73),
`web/src/dev/preview/peers.ts:153` (104), `preview/shutdown.ts:291` (66),
`features/accounts/account-import.ts:9` (84), `login-watch.ts:14` (83),
`chat/attachments/attachments.ts:9` (62), `chat/availability.ts:15` (56) and `:22` (57),
`chat/header/agent-settings.ts:27` (64), `chat/limit-offer.ts:18` (81),
`chat/projects/chat-projects.ts:19` (65), `chat/prompts/prompt-card.ts:37` (61),
`chat/subagent.ts:17` (59), `settings/sections/auto-continue.ts:4` (53),
`settings/sections/parity/parity.ts:13` (54), `settings/sections/shared-agent-config.ts:4` (48),
`terminal/Terminal.tsx:321` (56), `workspace/sessions/migration/continue-line.ts:19` (76) and `:31` (79),
`folder-trust-line.ts:8` (80), `permission-line.ts:15` (86), `lib/transport/protocol-support.ts:26` (52).

Fork gate calls (37): `cli/src/lib/host/shutdown/engine.ts:126` (67), `helper.ts:68` (74) and `:89`
(67), `cli/src/lib/installation/host/purge.ts:55` (87), `shared/src/node/control/shutdown.ts:52` (72),
`shared/src/node/host-control.ts:282` (67), and in `web/src/features/`: `accounts/account-import.ts:24`
(84), `accounts/login-watch.ts:23` (83), `artifacts/artifact-actions.ts:241` (98),
`chat/attachments/attachments.ts:19` (62), `chat/availability.ts:27` (57) and `:57` (56),
`chat/header/agent-settings.ts:34` (64), `chat/limit-offer.ts:28` (81),
`chat/projects/chat-projects.ts:30` (65), `chat/prompts/prompt-card.ts:40` (61), `chat/subagent.ts:22`
(59), `host-shutdown/offer.ts:26` (67) and `:30` (74), `past-chats/archive/availability.ts:17` (88),
`:22` (87), `:31` (90) and `:39` (89), `past-chats/continue/availability.ts:17` (96),
`project-memory/availability.ts:13` (97), `settings/sections/auto-continue.ts:13` (53),
`settings/sections/history-skill.ts:24` (94), `settings/sections/parity/parity.ts:19` (54),
`settings/sections/profile-deletion.ts:28` (87), `settings/sections/shared-agent-config.ts:13` (48),
`terminal/Terminal.tsx:320` (56), `workspace/sessions/migration/continue-line.ts:24` (76) and `:36`
(79), `folder-trust-line.ts:13` (80), `permission-line.ts:20` (86), `workspace/sessions/worktree-list.ts:24`
(73), and `web/src/lib/transport/protocol-support.ts:26` (52).

The greps that find them, from the repository root:

```
1. git grep -n -P "major:\s*28,\s*minor:\s*(4[7-9]|[5-9]\d|1[01]\d|120)\b" -- packages scripts
2. git grep -n -P "major:\s*28,\s*$" -- packages
3. git grep -n -P "(?<![\w.])28\.(4[7-9]|[5-9]\d|1[01]\d|120)(?!\d)" -- packages scripts ':!packages/shared/protocol'
4. git grep -n -E "_MINOR\s*=|28\.\\$\{|PROTOCOL_VERSION\.minor\s*[-+]" -- packages scripts
5. git grep -n "supportsApplicationFeature(" -- 'packages/*/src/**'
6. git grep -n -P "major:\s*PROTOCOL_VERSION\.major,\s*minor:\s*\d+" -- packages
7. git grep -n -P "\.minor\s*[-+]\s*\d" -- packages scripts
8. git grep -n -P "[A-Z_]+(FEATURE|INTRODUCED)\.(minor|major)" -- packages
9. git grep -n -P "protocol:\s*PROTOCOL_VERSION\b|\.\.\.PROTOCOL_VERSION\b" -- packages
10. git grep -n -P "setQueryData\(\s*\[\s*.version." -- packages
11. git grep -n -P "versionResponseSchema\.(safe)?[pP]arse|api<VersionResponse>" -- 'packages/*/src/**'
```

Grep 1 finds 202 lines holding 205 objects. Grep 2 finds lines that end in `major: 28,`: 12 lines,
of which only `Terminal.tsx:321` is a fork floor. The other 11 are official floors (for example
`settings/sections/accounts.tsx:351`, 28.37, and `shell/use-status-cache-sync.ts:57`, 28.44) or the
gap table itself. Grep 3 finds 1,066 lines (the match count above counts every match). Grep 6 finds
3 lines, one a fork floor (`model.test.ts:534`). Grep 7 finds 22 lines and grep 8 finds 23. Grep 9
finds 45 lines, grep 10 finds 9 and grep 11 finds 12 readers (10 parses and 2 unparsed
`api<VersionResponse>` fetches). Grep 11 does not see readers of the schemas that embed the version
(`connection-auth.ts:76` and `:91`). Their one gate-feeding reader is host control
(`host-control.ts:428`), named in 5.1, and the check test follows the embedding.

After the switch: 1 finds nothing, 2 only official floors, 3 only the legacy table and its tests,
4 only the identity test at `update-authority.test.ts:174`, 5 only official floors, 6 nothing with
a fork number, 7 only `.fork` arithmetic and the identity test, 8 no `.minor` of a fork floor,
9 only the allow-listed identity and display sites, 10 nothing (seeds use the helper), and 11 only
`readPeerVersion` wrappers and the raw allow-list of 5.1. The check test in 5.7 enforces this
without grep, because a regex over lines misses split objects.

### 5.3 C3: compatibility in both directions

Builds: O-old is official 0.6.4 or older (28.46 or below). O-fut is a future official build, 28.50 for
example. PM is a pre-merge fork test build, 0.5.11 to 0.5.29, reporting old numbers 28.63 to 28.109
with no gap rule. M119 and M120 are merged builds at 28.119 and 28.120 with today's gap rule. N is
the new build: 28.46 with fork 121. N' is a later fork build that has merged official 47 to 60 and
reports 28.60 with a higher fork counter. No build in this list orders builds by application minor, so a
lower minor never causes an update offer (handshake majors only, `handshake.ts:12-19`, and the same
at `ae326d29`).

Client to daemon (the client gates what it asks for):

| Client | Daemon | What happens |
| --- | --- | --- |
| N | O-old | Official as reported, fork 0. Official 37 to 46 by minor, no fork feature asked. |
| N | O-fut | Official as reported (D5 last rule), fork 0. Official 37 to 46 used, no fork feature asked. |
| N | PM | D5 PM rule: official 36, fork equal to the old number. No official 37 to 46 asked. (The workspace requests `overview=list` over SSH with no protocol gate, at `queries.ts:191-195` and `:251`, as official does. PM ignores the parameter and `queries.ts:202` takes its plain reply.) Fork features up to the old number offered, all held. Windows Shut down and the purge history line work from the PM release metadata. |
| N | M119 | D5 119 rule: official 36, fork 0. Safe, tests only. |
| N | M120 | D5 120 rule: official 46, fork 0. Official features correct, fork hidden. Tests only. |
| N | N | Everything. |
| N' | O-fut at 28.50 | Official 50, fork 0. Official 47 to 50 used, 51 to 60 hidden. |
| N' | PM | Official 36, fork equal to the old number. Official 47 to 60 never asked. |
| N' | M119 or M120 | Official 36 or 46, fork 0 by the two merged rules. Official 47 to 60 never asked. Without the 120 rule N' would read official 120 here and call routes M120 lacks. |
| N' | N | Official 46, fork 121. Official 47 to 60 hidden, fork features up to 121 used. |
| O-old | N | Reads 28.46, strips `fork`. Every official floor it has is held. |
| O-fut | N | Reads 28.46. Its floors 47 and above read as missing, which they are. This is the fix for the official remote app case. |
| PM | N | Reads 28.46. Its old floors 37 to 46 (transcript retention to the terminal tab view) read as present and are held by N with the same wire shapes. Its old 47 to 109 read as missing: a degrade, never an overclaim. |
| M119 or M120 | N | Reads 28.46. Its gap rule grants official 37 to 46, held. Its fork floors 47 to 120 read as missing: a degrade. |
| O-old (28.37 to 28.46) | PM | Overclaims today and N does not change it. PM reports 28.63 to 28.109 and holds none of official 37 to 46, so an official 0.5.13, 0.6.3 or 0.6.4 client may call those routes. |
| O-old (28.38 to 28.46) | M119 | Overclaims official 38 to 46 the same way. Tests only. |
| O-old | M120 | Correct: M120 holds official 37 to 46. |
| O-fut | PM, M119 or M120 | Overclaims official 47 and above, for the same reason. |

The overclaim rows are daemons that report one number for two feature sets, which is the problem
this design removes. N cannot change what an older daemon reports, so the only remedy is to update
the host to N. The kept test home is the one installed PM host and goes first (section 8).

Daemon to client: the daemon reads a client's application protocol only for the 25.10 interruption
consent (`coordinator.ts:184-185`) and the 25.x floors in preflight (`preflight/compatibility.ts:129`
checks majors). No fork floor is read on the daemon side, so every pair behaves as today. N sends
`frontend` as application only, which every daemon's strict schema accepts.

CLI update approval (handshake, host update, adoption):

| Pair | What happens |
| --- | --- |
| N CLI, any 28.x daemon | `proceed`. No upgrade is offered, as today. |
| Any 28.x CLI, N daemon | `proceed`. Nothing reads 28.46 as older than 28.120, because no code orders by minor. |
| N CLI, 25.7 daemon (the Windows port) | `upgrade-daemon` with approval, unchanged. A 25.7 CLI against N is told to update the CLI, unchanged. |
| N updating PM, M120 or N | Stage receipts and adoption compare the candidate's own `PROTOCOL` file (28.46) with its own reports, so they agree. The outgoing daemon's preflight compares majors only. A PM or O-old updater reads N's `HOST_CAPABILITIES.json` unchanged in shape. |
| M119 or M120 daemon updating to N | Its strict reader (`fork-capabilities.ts:18-25`) refuses N's new field. The outgoing daemon's preflight catches the throw from `stagedReleaseCeiling` and records `candidate_unavailable` (`updates/preflight/compatibility.ts:117-125`). The worker, restart claim and recovery shutdown (`worker/execute.ts:45`, `recovery/restart/claim.ts:74`, `recovery/shutdown.ts:50`) would throw the same way. No such daemon is installed. |
| M119 or M120 Windows CLI installing N | `releaseForkCeiling` (`cli/src/lib/installation/windows/upgrade-steps.ts:323-331`) fails its `safeParse`, returns null and reads N as a pre-merge release. The single ceiling then refuses a database already on the fork track, so the upgrade is refused (`windows/upgrade.ts:578-585`). No such CLI is installed. |
| N daemon or CLI reading a later release with more fields | Accepted, unknown keys dropped (D4), so this block happens only once, at N. |
| O-old, O-fut or PM smoke checks of an N archive | `PROTOCOL` reads `28.46` and `puddled --version` prints `(protocol 28.46)`. Both match. |

Runtime owner: the application counter never enters runtime IPC or runtime records (no application
field in `shared/src/runtime/`, git grep). Runtime 1.4 and its floor at `command-flags.ts:26` are
unchanged for every pair of fork daemons and owners. Two pairs with an official daemon on a host
whose runtime came from the fork are wrong today, and this design does not change them:

| Daemon | Selected runtime or owner | What happens |
| --- | --- | --- |
| Official 0.6.4 | PM 1.3 | The official launcher sends `command_args` whenever the runtime minor is 3 or above (`ef870991:packages/daemon/src/runtime/lifecycle/launcher.ts:317`). The PM 1.3 launch schema has no such field (`command-flags.ts:4-9`, `c99cf608:packages/shared/src/runtime/protocol.ts:18`), so launches with flags are refused (inferred: not traced through the strict parse). |
| A future official daemon at runtime 1.4 | N at runtime 1.4 | Reads the fork's 1.4 as holding official's new 1.4 feature (inferred). |

Both need an official daemon installed over a fork host. Nothing in the fork does that, and an
official daemon reads only the upstream database counter (`docs/spec/host/fork-data.md:117-126`),
so this setup is unsupported already (inferred). `DAEMON_RUNTIME_CAPABILITIES.json` states 28.46 and is checked only against
the same candidate's `HOST_CAPABILITIES.json` (`checkpoints/compatibility.ts:26-30`).

Connector and remote app:

| App | Connector and daemon | What happens |
| --- | --- | --- |
| Official remote app, any version | N and N | Sees 28.46 plus connector booleans. Uses official features up to 46, never fork routes. |
| N remote app | N and N | Sees fork 121, everything. |
| N remote app | O-old or O-fut | No fork field: official as reported, fork 0. |
| N remote app | PM and PM | D5 PM rule, as in the first table. |
| Official remote app at 28.37 or above | PM and PM | Overclaims today, unchanged: the PM connector adds only its booleans (`c99cf608:packages/connector/src/upstream.ts:212-238`). Remedy: update the host. |
| N remote app | old connector with an N daemon, during a restart | The old connector strips `fork`: official 46, fork 0, a degrade until it restarts. |
| Any | connector booleans | Still gated on official minors (`upstream.ts:218-235`: 22.4, 28.35 and major 26), all held at 28.46. |

### 5.4 C4: the runtime protocol waits

Decision: keep runtime 1.4 now and give it the same treatment at the next official runtime minor.

- Runtime peers are private owners on the same host, pinned to installed releases. No remote or
  official client reads it. The one cross-build reader is an official daemon installed over a fork
  host (the runtime rows of 5.3). That pair is wrong today: an official 0.6.4 daemon sends
  `command_args` to a PM 1.3 runtime that lacks them, and a future official 1.4 daemon would
  overclaim against N's 1.4 owners. Moving now would fix only the second half and still needs a
  legacy rule for the first. The setup is already unsupported (inferred, 5.3), so it is resolved
  at the runtime review below, not now.
- The fork adds no runtime minors. Its runtime features use capability files
  (upstream-merge.md 2.4), so the offset is one number, with one floor (`command-flags.ts:10`).
- Moving now means reading a pre-merge 1.3 owner, which lacks `command_args`, as official 1.3,
  which has it. That needs its own legacy rule by owner build, for no gain today.
- At the next official runtime minor the merge adopts official's runtime numbers, moves the fork's
  Windows messages to a runtime capability flag, and reads pre-merge owners by their recorded build,
  as D5 does. It is reviewed then.

### 5.5 C5: alternatives weighed

- Keep today's scheme, a move plus a gap rule per merge. Rejected: about 1,300 sites move at each
  merge that brings official 47 and above, the gap rules stack, and official clients newer than the
  merge overclaim against our daemons until it lands.
- A reserved high band, fork feature n at 28.(1000 plus n). Rejected: a single minor still tells an
  official 28.50 client that our daemon holds official 47 to 1121.
- A separate major, say 128. Rejected: official clients refuse it (`handshake.ts:16-18` tells them
  to update the CLI), official remote apps cannot use our daemon at all, and our own builds need a
  compatibility exception.
- Named fork capabilities, a list of feature names in the version response. Rejected for now: 74
  names on the wire and in review, while every other protocol in the tree is a counter. A counter
  keeps the present gate shape.
- Do not build it. The case for waiting is that nothing persisted depends on the application minor.
  Rejected because official added ten minors in three weeks (upstream-merge.md 2.5), and because
  building before 0.6.1000 avoids ever installing a 28.119 or 28.120 build.
- Sub-choices: compact numbering (D2), a top-level wire field (D3), a `FORK_PROTOCOL` file (D4) and
  a conservative legacy reading that gives every no-field peer at 47 to 120 official 36 and fork 0
  (D5). The conservative reading was rejected because it hides Windows Shut down and the purge
  history line from the kept test home's PM release, and hides official 37 to 46 from future
  official builds.
- Where to normalise (D13, changed after review). (a) A required `fork` on every gate, the first
  draft: typecheck proves every gate normalised, but 19 official byte-identical files diverge and
  every later official gate call fed from a raw type needs a hand edit. (b) A normalising transform
  inside `versionResponseSchema`: no official caller changes, but identity checks then compare a
  normalised minor with a raw `PROTOCOL` file, and future official identity code would inherit that
  silently. (c) Normalise at the readers, fail safe at official gates, and check the readers: six
  one-line edits in official files, identity untouched, and an unnormalised path hides official
  features instead of claiming them. (c) wins.

### 5.6 C6: persisted data and the documents

Persisted meaning does not change. `desktop-install.json`, stage receipts, update ledgers,
adoption receipts and checkpoints keep application-only protocols. Records written by PM builds
keep their old numbers as history. No persisted record holds 28.119 or 28.120 outside test homes.
The one format change is the optional `protocol` object of `FORK_CAPABILITIES.json`, which is
release metadata, not user data.

Documents:

- `packages/shared/PROTOCOL.md`: a short section at its end, "This fork", kept apart from upstream's
  text to keep merges clean. It says that fork-only wire changes bump `FORK_PROTOCOL_VERSION` and
  never `PROTOCOL_VERSION`, that fork gates use `supportsForkFeature`, that merges take official's
  minor unchanged, and that the one-time drop from 120 to 46 is recorded in `protocol/fork.md`. It
  also says that a merge routes any new official version reader through `readPeerVersion` (or puts
  it on the raw allow-list for identity) and never adds a gap rule.
- `packages/shared/protocol/fork.md`: rewrite "Numbering". Add the fork 121 entry at the top. Older
  entries keep "Application 28.n" and the Numbering section says how to read them. It records that
  `FORK_CAPABILITIES.json` fields are additive from N on and that a breaking change needs `format: 2`
  (D4).
- `CLAUDE.md`: the conventions line about `PROTOCOL_VERSION` (line 49) adds the fork counter and
  `supportsForkFeature`, and keeps application, runtime, connector and fork numbers distinct.
- SPEC: `docs/spec/connections/fork-api.md` replaces "Fork minors above upstream's" (line 584) with
  "Fork protocol counter" (the field, legacy reading, release metadata and display).
  `docs/spec/runtime/launch.md:53-58` and `docs/engineering/host/installation.md:106` mention the new
  optional field of `FORK_CAPABILITIES.json`. `docs/spec/connections/compatibility.md` stays
  upstream's.
- The rest of the SPEC, the engineering docs and the user guides describe current behaviour, so they
  must not keep numbers no host will report. At `dbf73f32` fork `28.n` text appears in 245 lines of
  17 files under `docs/spec/` (`connections/fork-api.md` 88, `connections/http.md` 55,
  `sessions/fork-adapters.md` 45, `sessions/chat.md` 18, `workspace/history.md` 13,
  `huddle/execution/fork-huddle.md` 6, `workspace/fork-workspace.md` 5, `host/shutdown.md` 4,
  `workspace/settings.md` 2, `sessions/adapters.md` 2, and one each in `sessions/worktrees.md`,
  `host/fork-data.md`, `host/architecture.md`, `editor/changes.md`, `connections/websocket.md`,
  `connections/remote.md` and `clients/fork-clients.md`). It also appears in 30 lines of 7 files under
  `docs/engineering/` (`map.md` 8, `host/windows-native.md` 7, `features/memory-and-history.md` 6,
  `features/chat-and-accounts.md` 5, `features/shutdown.md` 2, and one each in `huddle/operations.md`
  and `features/artifacts-and-schedules.md`) and in 5 lines of 2 guides (`docs/guides/puddlang.md:128`,
  `docs/guides/huddle/README.md:468`, `:494`, `:527`, `:548`). Each line changes "application 28.n"
  or "a 28.n host" to "fork n" in the switch commit. Grep 3 of 5.2, run over `docs/spec`,
  `docs/engineering` and `docs/guides`, must then find nothing.
- `docs/roadmap/upstream-merge.md`: 2.5 points here. Sections 2.1 to 2.3 gain one line: superseded for
  new work by this design.
- `CHANGELOG.md`: one Daemon line (the version response reports official's minor and the fork
  counter) and one Frontend line (fork features follow the fork counter). Its 108 unreleased lines
  that name a fork `28.n` describe the next release, which will report fork n, so they change to
  "fork n" in the same commit. Archived changelogs stay as they are.
- The dated line of D11 in every record that holds a fork number.

### 5.7 C7: tests

- Comparator, `shared/test/fork/protocol.test.ts`: same major needed, `fork >= floor`, missing peer
  false, `SELF_PROTOCOL` holds every table entry, `supportsApplicationFeature` refuses a floor above
  the peer's normalised minor, refuses an official floor at 28.37 or above for a peer object with no
  `fork` key and accepts one at 28.36 or below, and `readPeerVersion` is idempotent.
- Legacy table, `shared/test/fork/legacy.test.ts`, one row per build, each stating the expected
  official minor and fork:
  - official: 0.4.9 at 26.3 (26.3, 0), 0.5.0 at 26.22 (26.22, 0), 0.5.13 at 28.37 (37, 0), 0.6.4 at
    28.46 (46, 0).
  - future official: 0.6.9 at 28.50 (50, 0), 0.7.0 at 28.118 (118, 0), 0.7.0 at 28.119 (36, 0, the
    119 rule), 0.7.0 at 28.120 (46, 0, the 120 rule), 0.7.0 at 28.121 (121, 0).
  - PM: 0.5.11 at 28.63 (36, 63), 0.5.12 at 28.68 (36, 68), 0.5.29 at 28.109 (36, 109), an early PM
    at 0.5.14 and 28.40 (36, 40).
  - merged: M119 at 0.6.2 and 28.119 (36, 0), M120 at 0.6.4 and at 0.6.1000, both 28.120 (46, 0).
  - a development daemon at 0.0.0 and 28.109 (109, 0, the known development risk).
  - N with the field (46, 121) and N with the field stripped, version 0.6.1000 (46, 0).
  - gates: an N' client (official floor 28.55) against the M120 row refuses, against the 0.6.9 row
    refuses, and against an official 28.60 row accepts.
  It replaces `shared/test/fork-protocol-gap.test.ts`.
- Mapping and floor check, rewriting `shared/test/fork-protocol-floors.test.ts`: it lists every floor
  in product source (objects across lines, `{ fork: n }` literals, gate calls) and prints the list.
  It fails on any `major: 28, minor` above `PROTOCOL_VERSION.minor`, any `{ fork: n }` not in the
  table, any `28.n` with n from 47 to 120 outside the legacy allow-list, any `_MINOR` constant or
  `28.${` template in tests, and a missing fork.md entry for a table number. Two tripwires fail once
  `PROTOCOL_VERSION.minor` reaches 119 or 120 while the matching rule of D5 remains. It also lists
  and checks, without grep:
  - every version reader (greps 11 and the embedding schemas of 5.2): each is a `readPeerVersion`
    wrapper or on the raw allow-list of 5.1.
  - every raw `protocol.minor` or `minor >=` comparison in product source: none with a literal of
    37 or above outside `protocol.ts` and `fork/`.
  - every version producer in tests, e2e and preview (greps 6, 7, 9 and 10): none builds a peer
    from `PROTOCOL_VERSION`, a spread of it, or a bare `minor` override, and none seeds
    `['version']` directly, outside the helper and the identity allow-list.
- Wire: the daemon version route and control info report `{ 28, 46, fork: 121 }`. A copy of
  official's `versionResponseSchema` (from `ef870991`) strips `fork`. The connector relay keeps it.
  `FORK_CAPABILITIES.json` with and without `protocol`, with an unknown extra key (accepted and
  dropped), with an unknown key inside `database` (refused), and with a mismatched `version`, which
  reads as fork 0.
- Handshake and update approval, one case per row of the tables in 5.3: `decideHandshake` never
  returns `upgrade-daemon` within major 28, `HostUpdateOnlyScope` ignores `fork`, `frontend` equals
  `PROTOCOL_VERSION` exactly, the Windows supervisor passes `SELF_PROTOCOL` and
  `requestHostShutdown` is not `unsupported` on win32, and Windows Shut down and the purge line are
  offered for PM and N release trees but not for O-old.
- Web: the fork gates against O-old, O-fut, PM, M120 and N version responses. Both `['version']`
  fetchers store the same normalised object, and the five remote and host update readers return
  normalised peers. The older-daemon cases use `versionFixture({ fork: 66 })` and the like, so they
  fail for the right reason.
- Smoke: `puddled --version` still prints `(protocol 28.46)` and matches `PROTOCOL`
  (`scripts/test-host-tarball.mjs` and the Windows smoke units).
- Harness: the Windows CLI e2e that installs 0.6.4 then 0.6.1000 asserts after each step that
  `/api/version` reports 28.46 with fork 121, and that the inventory's 0.6.4 ledger entry (28.46) now
  agrees with the tree build, which removes the collision noted in upstream-merge.md section 3.

## 6. Crash points

- The daemon is updated to N while a UI is older: fork features above 46 (M120) or above old 46
  (PM) hide. Nothing is sent that N lacks. Updating the client restores them.
- The connector lags the daemon: `fork` is stripped and the remote app degrades until the
  connector restarts from the same release.
- The selected release changes between reading `HOST_CAPABILITIES.json` and
  `FORK_CAPABILITIES.json`: the versions differ, the reader throws, and the gate reads unsupported.
- A host update fails or is rolled back: the old daemon reports its old number and D5 reads it. A
  PM release is recognised by its 0.5.x version.
- Someone appends the fork counter to `PROTOCOL` or the `--version` line: every older installer's
  smoke check fails. The smoke test in 5.7 guards it.
- Someone adds `fork` to `frontend` in an update command: every older daemon's strict schema
  refuses the command. The test in 5.7 guards it.
- The Windows supervisor keeps passing `PROTOCOL_VERSION`: typecheck fails (D13). Without D13,
  `requestHostShutdown` would answer `unsupported` and no Windows daemon could be stopped gracefully.
- The two `['version']` fetchers disagree: whichever runs first fills the cache. D13 and the web
  test make them share one fetcher.
- A PM development daemon reports 0.0.0: D5 reads it as official. Development only.
- A later merge brings an official version reader that skips `readPeerVersion`: official gates fed
  by it refuse floors at 28.37 or above against every peer (the fail-safe of D13), which hides
  features but never claims them, and the floor check fails until the reader is fixed.
- A later merge brings a raw official `minor >= 48` comparison: the floor check fails on its literal.
- An N client reaches a merged 28.120 build after a merge past 46: the 120 rule reads official 46.
- Commits 1 and 2 of the plan change no behaviour and are installable. Commit 3 is atomic. As with
  the merge steps, no build from a commit between them is installed.

## 7. Commit plan

Each commit writes its tests first and sees them fail.

1. `feat(shared): add the fork protocol counter` (no behaviour change). Adds `fork/protocol.ts`,
   `fork/legacy.ts` and `fork/floors.ts`, exported but unused. Tests: comparator and legacy table.
   Docs: none.
2. `feat(shared): read the fork counter from release metadata`. The schema of
   `FORK_CAPABILITIES.json` accepts the optional `protocol`, and `readInstalledForkCapabilities`
   returns it. The outer object and `protocol` stop being strict, `database` stays strict (D4).
   Nothing writes the field yet, so no build of this commit states a fork counter beside 28.120.
   Tests: schema with and without the field, unknown keys outside and inside `database`, mismatched
   version, and the Windows `releaseForkCeiling` on the same cases.
   Docs: `docs/spec/runtime/launch.md`, `docs/engineering/host/installation.md`.
3. `feat(protocol): gate fork features on the fork counter` (the switch, fork 121). Wire field,
   `daemonVersionResponse`, `--fork-capabilities` writing `protocol.fork`, `PROTOCOL_VERSION` 28.46,
   the fail-safe in `supportsApplicationFeature`, `PeerProtocol` at every fork gate, `readPeerVersion`
   at the readers of 5.1 (web query, host control `peer`, `DaemonClient.version()`, the five remote and
   host update parses, release metadata, `SELF_PROTOCOL`), the 53 constants and 38 fork gates
   rewritten, `application-gap.ts` removed, the four preview old-host answers and `data.ts`, the
   `versionFixture` helper and every version producer of Appendix C, protocol comments, tests and
   fixtures rewritten by one reviewed scripted pass, then by hand where typecheck and the floor check
   point. It touches six official byte-identical readers by one line each (5.1) and no official
   gate caller. Tests: the floor check, wire, handshake and approval scenarios, web gates, smoke.
   Docs: PROTOCOL.md, fork.md, CLAUDE.md, `fork-api.md` and the other spec, engineering and guide
   lines of 5.6, CHANGELOG, upstream-merge.md 2.1 to 2.3 line.
4. `feat(desktop): show the fork counter` and the CLI inventory display (D12). Tests: inventory
   line. Docs: none beyond CHANGELOG.
5. `test(e2e): check both counters across an upgrade`. The harness case of 5.7.
6. `docs(acceptance): record the fork counter`. The dated lines of D11 and the results.

## 8. What stays manual

- On the kept test home (native Windows): launch the new worktree frontend against the installed
  0.5.29 daemon first and check that the workspace loads and fork features up to the old number
  appear. Then install the first test build (0.6.1000 or later) with `puddle upgrade daemon
  --tarball`, and check `/api/version` (28.46 with fork 121), chat mode, the Shut down offer, and a
  continued chat. Never purge this home.
- Optional: an official desktop or remote app against an N daemon, checking that official features
  work and no fork route is called.
- At the merge that brings official 28.47 or above: confirm no floor moved and no gap rule was added.
  At the merge that brings 28.119: remove the 28.119 rule, as the tripwire demands.
- At the next official runtime minor: the runtime review of 5.4.

## Appendix A: fork floor objects in tests

152 objects in 63 files (file: lines).

- `packages/cli/test/host/shutdown/engine.test.ts`: 504
- `packages/cli/test/host/shutdown/helper.test.ts`: 29, 129
- `packages/cli/test/host/shutdown/windows.test.ts`: 145
- `packages/cli/test/installation/host/remove.test.ts`: 288
- `packages/cli/test/installation/windows-installer.test.ts`: 167
- `packages/cli/test/installation/windows-upgrade-home.test.ts`: 115
- `packages/cli/test/installation/windows-upgrade.test.ts`: 67
- `packages/cli/test/transport/posix-invariance.test.ts`: 258, 420
- `packages/daemon/test/updates/coordinator-windows.test.ts`: 57
- `packages/shared/test/account-usage.test.ts`: 22, 78
- `packages/shared/test/api.test.ts`: 56
- `packages/shared/test/artifacts.test.ts`: 108, 110
- `packages/shared/test/control/host-control-proof.test.ts`: 94, 216
- `packages/shared/test/history-agent.test.ts`: 57
- `packages/shared/test/history-archive.test.ts`: 21, 23
- `packages/shared/test/history-continue.test.ts`: 84, 89, 369
- `packages/shared/test/history-imports.test.ts`: 59, 60, 63
- `packages/shared/test/history-resolve.test.ts`: 20, 22
- `packages/shared/test/history-search.test.ts`: 18, 20
- `packages/shared/test/history-skill.test.ts`: 24, 26
- `packages/shared/test/host-shutdown.test.ts`: 231, 235, 331
- `packages/shared/test/huddle/completed-cleanup.test.ts`: 16, 21
- `packages/shared/test/huddle/folder-trust.test.ts`: 11, 13
- `packages/shared/test/huddle/quiet-paging.test.ts`: 14
- `packages/shared/test/huddle/runs.test.ts`: 12, 14
- `packages/shared/test/huddle/skip-permissions.test.ts`: 16, 21
- `packages/shared/test/huddle/spawn-options.test.ts`: 20, 25
- `packages/shared/test/launch-options-codex-efforts.test.ts`: 19
- `packages/shared/test/login-watch.test.ts`: 37, 40
- `packages/shared/test/peer-asks.test.ts`: 56, 178, 181, 253, 256, 288, 291
- `packages/shared/test/peer-control.test.ts`: 24, 26
- `packages/shared/test/peer-move-note.test.ts`: 15, 17
- `packages/shared/test/peer-move.test.ts`: 35, 37
- `packages/shared/test/peer-read.test.ts`: 32
- `packages/shared/test/peer-relay.test.ts`: 44, 45, 47
- `packages/shared/test/peer-settings.test.ts`: 30
- `packages/shared/test/peer-start.test.ts`: 28
- `packages/shared/test/peer-takeover.test.ts`: 18, 21
- `packages/shared/test/project-memory.test.ts`: 25, 27
- `packages/shared/test/repo-worktrees.test.ts`: 14, 15, 18
- `packages/web/test/accounts/account-import.test.ts`: 7, 8
- `packages/web/test/accounts/login-watch.test.ts`: 10, 11, 14
- `packages/web/test/artifacts/artifact-actions.test.ts`: 379
- `packages/web/test/chat/attachments/attachments.test.ts`: 24, 25, 27, 30
- `packages/web/test/chat/availability.test.ts`: 23, 30, 43, 75
- `packages/web/test/chat/header/agent-settings.test.ts`: 57, 58, 60
- `packages/web/test/chat/limit-offer.test.ts`: 122, 123, 124, 125
- `packages/web/test/chat/projects/chat-projects.test.ts`: 26, 27
- `packages/web/test/chat/prompts/prompt-card.test.ts`: 66, 67
- `packages/web/test/chat/subagent.test.ts`: 28, 29, 30
- `packages/web/test/dev/login-fixture.tsx`: 88, 91
- `packages/web/test/host-shutdown/model.test.ts`: 532, 550, 566, 567, 571
- `packages/web/test/past-chats/archive-list.test.ts`: 71, 72, 73, 74, 76, 77, 78
- `packages/web/test/peers/peer-view.test.ts`: 478, 479, 480, 481
- `packages/web/test/settings/auto-continue.test.ts`: 10, 11, 15
- `packages/web/test/settings/parity.test.ts`: 29, 30, 31
- `packages/web/test/settings/profile-deletion.test.ts`: 18, 19
- `packages/web/test/settings/shared-agent-config.test.ts`: 11, 12, 16
- `packages/web/test/workspace/sessions/migration-preflight.test.ts`: 91, 95, 104, 105, 106
- `packages/web/test/workspace/sessions/migration/continue-line.test.ts`: 16, 17, 98, 99
- `packages/web/test/workspace/sessions/migration/folder-trust-line.test.ts`: 69, 70
- `packages/web/test/workspace/sessions/migration/permission-line.test.ts`: 130, 131
- `packages/web/test/workspace/sessions/worktree-list.test.ts`: 12, 20, 22

## Appendix B: fork `28.n` text on test code lines

157 lines in 90 files (file: lines). Most are test titles such as "(28.58)". The rest are
expected versions, `PROTOCOL` fixtures and `--version` lines.

- `packages/cli/test/helpers/windows-archive.ts`: 33, 53, 78
- `packages/cli/test/installation/host/remove.test.ts`: 271
- `packages/cli/test/installation/windows-installer-units.test.ts`: 126, 147, 151, 159, 165, 173
- `packages/connector/test/authority.test.ts`: 67
- `packages/connector/test/launch-options-policy.test.ts`: 52
- `packages/daemon/test/agents/claude-code/transcript-projection.test.ts`: 391, 630, 700
- `packages/daemon/test/host/shutdown/journal.test.ts`: 69
- `packages/daemon/test/http/app.test.ts`: 140
- `packages/daemon/test/http/migration-skip-downgrade-route.test.ts`: 114
- `packages/daemon/test/http/profile-settings-routes.test.ts`: 332
- `packages/daemon/test/http/projects-routes.test.ts`: 188
- `packages/daemon/test/pty/ws-gateway-output.test.ts`: 325
- `packages/daemon/test/security/launch-options-access.test.ts`: 129
- `packages/daemon/test/security/profile-access.test.ts`: 164, 236, 296
- `packages/daemon/test/worktrees/worktree-prune.test.ts`: 86
- `packages/shared/test/account-import.test.ts`: 10, 26, 38
- `packages/shared/test/account-switch.test.ts`: 58, 133
- `packages/shared/test/account-usage.test.ts`: 20, 21, 68, 77
- `packages/shared/test/api.test.ts`: 55, 59, 91, 125, 246, 503, 546, 569
- `packages/shared/test/artifacts.test.ts`: 97, 107
- `packages/shared/test/control/host-control-proof.test.ts`: 71, 206
- `packages/shared/test/fork-session-overview.test.ts`: 69
- `packages/shared/test/history-agent.test.ts`: 56
- `packages/shared/test/history-archive.test.ts`: 19
- `packages/shared/test/history-continue.test.ts`: 82
- `packages/shared/test/history-imports.test.ts`: 55, 56, 154
- `packages/shared/test/history-links.test.ts`: 15
- `packages/shared/test/history-resolve.test.ts`: 18, 82
- `packages/shared/test/history-search.test.ts`: 16
- `packages/shared/test/history-skill.test.ts`: 22
- `packages/shared/test/host-shutdown.test.ts`: 58, 329, 330, 357, 380
- `packages/shared/test/huddle/completed-cleanup.test.ts`: 14
- `packages/shared/test/huddle/folder-trust.test.ts`: 9
- `packages/shared/test/huddle/quiet-paging.test.ts`: 11
- `packages/shared/test/huddle/runs.test.ts`: 10
- `packages/shared/test/huddle/skip-permissions.test.ts`: 14
- `packages/shared/test/huddle/spawn-options.test.ts`: 18
- `packages/shared/test/installation/stage-receipt-port.test.ts`: 62
- `packages/shared/test/last-turn.test.ts`: 92
- `packages/shared/test/launch-options-codex-efforts.test.ts`: 17, 18
- `packages/shared/test/launch-options-efforts.test.ts`: 17, 27
- `packages/shared/test/login-watch.test.ts`: 11, 36
- `packages/shared/test/migration-preflight.test.ts`: 86, 106
- `packages/shared/test/peer-asks.test.ts`: 54, 55, 176, 177, 235, 252, 286, 287
- `packages/shared/test/peer-control.test.ts`: 22, 23
- `packages/shared/test/peer-move-note.test.ts`: 11, 14
- `packages/shared/test/peer-move.test.ts`: 16, 34
- `packages/shared/test/peer-read.test.ts`: 30
- `packages/shared/test/peer-relay.test.ts`: 42, 43
- `packages/shared/test/peer-settings.test.ts`: 28, 29
- `packages/shared/test/peer-start.test.ts`: 26, 27
- `packages/shared/test/peer-takeover.test.ts`: 16, 17
- `packages/shared/test/repo-worktrees.test.ts`: 10, 11
- `packages/shared/test/shared-config.test.ts`: 49
- `packages/shared/test/transcript.test.ts`: 109, 120, 205, 238, 279
- `packages/web/test/accounts/account-import.test.ts`: 10
- `packages/web/test/accounts/login-flow.test.ts`: 83
- `packages/web/test/accounts/login-watch.test.ts`: 8, 9
- `packages/web/test/accounts/single-account.test.ts`: 7
- `packages/web/test/artifacts/artifact-actions.test.ts`: 376
- `packages/web/test/chat/activity.test.ts`: 279
- `packages/web/test/chat/availability.test.ts`: 28, 42, 74
- `packages/web/test/chat/header/agent-settings.test.ts`: 56
- `packages/web/test/chat/item-details.test.ts`: 106, 122, 131
- `packages/web/test/chat/limit-offer.test.ts`: 121
- `packages/web/test/chat/projects/chat-projects.test.ts`: 52
- `packages/web/test/chat/prompts/prompt-card.test.ts`: 65
- `packages/web/test/chat/subagent.test.ts`: 27
- `packages/web/test/chat/tool-summary.test.ts`: 190
- `packages/web/test/dev/account-import.mjs`: 136, 149
- `packages/web/test/dev/login.mjs`: 140, 150
- `packages/web/test/dev/migration-folder-trust.mjs`: 169
- `packages/web/test/dev/migration-preflight.mjs`: 441, 471
- `packages/web/test/dev/profile-parity.mjs`: 326
- `packages/web/test/host-shutdown/model.test.ts`: 258
- `packages/web/test/lib/queries/account-events.test.ts`: 59
- `packages/web/test/lib/queries/session-events.test.ts`: 11
- `packages/web/test/lib/transport/ws-manager.test.ts`: 296, 621
- `packages/web/test/past-chats/archive-list.test.ts`: 70
- `packages/web/test/past-chats/availability.test.ts`: 62
- `packages/web/test/profile/usage-row.test.ts`: 164
- `packages/web/test/settings/auto-continue.test.ts`: 9
- `packages/web/test/settings/parity.test.ts`: 28
- `packages/web/test/settings/shared-agent-config.test.ts`: 10
- `packages/web/test/workspace/layout/layout-tree.test.ts`: 683
- `packages/web/test/workspace/sessions/migration-preflight.test.ts`: 102
- `packages/web/test/workspace/sessions/migration/continue-line.test.ts`: 15, 87, 97
- `packages/web/test/workspace/sessions/migration/folder-trust-line.test.ts`: 68
- `packages/web/test/workspace/sessions/migration/permission-line.test.ts`: 129
- `packages/web/test/workspace/sessions/worktree-list.test.ts`: 11

## Appendix C: relative floors and version producers

Relative floors, grep 7 of 5.2 (22 lines in 13 files, file: lines):

- `packages/daemon/test/runtime/lifecycle/agent-capabilities.test.ts`: 70 (identity, stays)
- `packages/shared/test/history-continue.test.ts`: 373
- `packages/web/src/dev/preview/continued-chat.ts`: 213
- `packages/web/src/dev/preview/conversation.ts`: 96
- `packages/web/src/dev/preview/history-continue.ts`: 130
- `packages/web/src/dev/preview/project-memory.ts`: 324
- `packages/web/test/dev/project-memory-fixtures.test.ts`: 432, 442
- `packages/web/test/past-chats/availability.test.ts`: 10, 12, 59, 63
- `packages/web/test/past-chats/continue/availability.test.ts`: 46, 53, 110, 113
- `packages/web/test/past-chats/continue/home.test.ts`: 110
- `packages/web/test/past-chats/continue/line.test.ts`: 124
- `packages/web/test/project-memory/availability.test.ts`: 23, 30, 53
- `packages/web/test/terminal/past-chat-links-entry.tsx`: 26

Floor reads `[A-Z_]+(FEATURE|INTRODUCED).(minor|major)`, grep 8 (23 lines in 10 files): mostly the
same lines, plus `packages/web/test/settings/history-skill.test.ts:28`. Four files above alias the
feature as `at` or `AT` and are found by grep 7 only.

Objects with an indirect major, grep 6: `packages/web/test/host-shutdown/model.test.ts:534` (fork 67).
`packages/cli/test/cli/puddlang-connection.test.ts:43` and `packages/cli/test/installation/host/purge.test.ts:47`
use minor 0 and stay.

Version producers, `protocol: PROTOCOL_VERSION`, grep 9 (41 lines in 35 files):

- product source, identity or display, stays: `packages/cli/src/lib/installation/component-versions.ts`: 332,
  `packages/daemon/src/updates/checkpoints/adoption.ts`: 141, `packages/desktop/src/main.ts`: 1354
- product source, becomes `daemonVersionResponse` or gains `fork`: `packages/daemon/src/daemon.ts`: 1328,
  `packages/daemon/src/http/routes/version.ts`: 7, `packages/web/src/dev/preview/data.ts`: 82
- identity tests, stay: `packages/shared/test/control/update-authority.test.ts`: 143, 234,
  `packages/daemon/test/updates/checkpoints/adoption.test.ts`: 71, 367, 396
- the rest move to `versionFixture` or `SELF_PROTOCOL`, or are confirmed to feed only majors and
  identity: `packages/cli/test/auth/proven-host.test.ts`: 83, `packages/cli/test/cli/updates.test.ts`: 36,
  `packages/cli/test/connection/selected-start.test.ts`: 98,
  `packages/cli/test/host/shutdown/windows-start.test.ts`: 117, `packages/cli/test/host/shutdown/windows.test.ts`: 416,
  `packages/cli/test/installation/host/restore.test.ts`: 48, `packages/cli/test/installation/upgrade.test.ts`: 95,
  `packages/cli/test/installation/windows-upgrade-routing.test.ts`: 120,
  `packages/connector/test/host-control-proof.test.ts`: 45, `packages/connector/test/maintenance/bridge.test.ts`: 62, 270,
  `packages/connector/test/participation.test.ts`: 24, `packages/daemon/test/host/removal/cli-process.test.ts`: 42,
  `packages/daemon/test/host/removal/purge-cli-process.test.ts`: 87,
  `packages/daemon/test/security/host-control-proof.test.ts`: 45, `packages/daemon/test/security/host-control.test.ts`: 20,
  `packages/daemon/test/security/host-shutdown.test.ts`: 37, `packages/daemon/test/security/remote/maintenance.test.ts`: 172,
  `packages/daemon/test/updates/continuity/historical-first-upgrade.test.ts`: 377,
  `packages/daemon/test/updates/maintenance/daemon.test.ts`: 97, `packages/daemon/test/updates/recovery/control.test.ts`: 52,
  `packages/daemon/test/updates/worker/daemon/execute.test.ts`: 135,
  `packages/shared/test/control/host-control-proof.test.ts`: 59, `packages/shared/test/host-maintenance.test.ts`: 63,
  `packages/web/e2e/fixtures/desktop-notifications.tsx`: 105, `packages/web/e2e/fixtures/file-manager.tsx`: 38,
  `packages/web/e2e/mobile-settings.test.ts`: 148, `packages/web/test/remote/push-notifications.test.ts`: 62, 145, 248

Spreads `...PROTOCOL_VERSION`, grep 9 (4 lines): `packages/cli/test/helpers/frontend-shutdown.ts`: 239 and
`packages/cli/test/helpers/frontend-updates.ts`: 106 (both take a bare `minor`, the first called 32 times,
with `{ minor: 66 }` at `packages/cli/test/host/shutdown/engine.test.ts:472`), and the identity helpers
`packages/shared/test/control/update-authority.test.ts`: 174 and `packages/shared/test/helpers/host-update.ts`: 26.

Direct `['version']` seeds, grep 10 (9 lines in 8 files): `packages/web/e2e/fixtures/desktop-notifications.tsx`: 105,
`packages/web/e2e/fixtures/file-manager.tsx`: 38, `packages/web/test/past-chats/continue/availability.test.ts`: 95,
`packages/web/test/past-chats/continue/home.test.ts`: 57, `packages/web/test/past-chats/continue/line.test.ts`: 96,
`packages/web/test/project-memory/availability.test.ts`: 39, `packages/web/test/terminal/parked-view-entry.tsx`: 84,
`packages/web/test/terminal/past-chat-links-entry.tsx`: 134, 199.

## Review findings and how they were resolved

Two adversarial reviews read the first draft at `dbf73f32`. Each finding was checked again in code
at the same commit. All fourteen hold, some in part. Reviewer A is the one that led with the legacy
reading, reviewer B the one that led with fixtures.

1. A: the legacy rule read a merged 28.120 peer as official 120, against the table. Holds:
   `application-gap.ts:5-7` says 28.120 builds hold official 37 to 46 only, and the old D5 last rule
   gave official 120. Fixed: D5 gains a 120 rule (official 46, fork 0) with its own tripwire, the
   5.7 legacy rows state each expected pair, and N' rows join 5.3 and the legacy test.
2. A: raw `protocol.minor` comparisons skip the normaliser. Holds as a future hazard. Every raw
   comparison today uses a floor of 28.35 or below (`upstream.ts:218-235`,
   `use-waiting-notifications.ts:278-281`, `settings/sections/host.tsx:70`,
   `cli/src/cli/management/updates.ts:49-50`, `cli/src/lib/installation/upgrade.ts:66-68`), which every
   28.x build holds. Fixed with item 8: readers normalise where they parse, official gates fail safe
   on an unnormalised peer, and the floor check fails on a raw literal of 37 or above and on any
   reader outside the normalised list and the raw allow-list. PROTOCOL.md's fork section states the
   merge rule.
3. A: the C3 matrix left out official clients against PM and merged daemons. Holds:
   `c99cf608:packages/connector/src/upstream.ts:212-238` relays PM's 28.109 with booleans only. Fixed:
   rows for O-old and O-fut against PM, M119 and M120, and an official remote app against PM. These
   daemons overclaim today, N cannot change that, and the remedy is updating the host, the kept test
   home first.
4. A: the strict `FORK_CAPABILITIES.json` reader would block every later field. Holds:
   `fork-capabilities.ts:18-25` is strict. Fixed: from N the outer object and `protocol` drop unknown
   keys, `database` stays strict, a breaking change needs `format: 2`, and fork.md records it (D4,
   commit 2).
5. A: the inventory missed indirect-major objects, relative arithmetic and `PROTOCOL_VERSION`
   fixtures. Holds: `model.test.ts:534`, 22 relative lines in 13 files (4 in the preview) and 41 plus
   4 producer lines. Fixed: greps 6 to 10 in 5.2, Appendix C, the `versionFixture` helper and the
   producer check in 5.7.
6. A: the runtime row claimed "unchanged for every pair" while an official daemon on a fork host
   misreads fork runtimes. Holds: `ef870991:packages/daemon/src/runtime/lifecycle/launcher.ts:317`
   against `c99cf608:packages/shared/src/runtime/protocol.ts:18`. Fixed: runtime rows in 5.3 and a
   C4 point. The decision to wait stands, because moving now fixes only half of that pair and the
   setup is unsupported already (inferred).
7. B: fixtures that build version responses pass typecheck and silently read fork 0. Holds:
   `cli/test/helpers/frontend-shutdown.ts:237-239` spreads `PROTOCOL_VERSION` with a bare `minor`, 32
   calls, `engine.test.ts:472` passes `{ minor: 66 }`, and 9 seeds skip the fetcher. Fixed with item 5.
8. B: D13 forced changes in 19 official byte-identical files. Holds: each of the 19 passes
   `git diff --quiet ef870991 HEAD`, and `cli/src/huddle/client.ts:34-40` types its peer as
   an object of two numbers without `fork`. Fixed: D13 now normalises at the readers and keeps official's gate signature.
   A normalising schema was weighed and rejected, because `update-authority.ts:40-44` and `:104-113`
   and `verification/adoption.ts:109` compare raw numbers with release metadata. The cost is six
   one-line reader edits, and 17 of the 19 gate callers stay byte-identical (5.1, 5.5).
9. B: D5 and the 5.3 table disagreed for 28.120. Same as item 1.
10. B: about 290 fork minors in the SPEC, engineering docs and user guides were outside C6. Holds:
    245 lines in 17 spec files, 30 in 7 engineering files, 5 in 2 guides, and 108 in the rolling
    `CHANGELOG.md`. Fixed: 5.6 lists them, the switch commit rewords them to "fork n", and grep 3
    over those folders must then find nothing.
11. B: relative floor expressions were not enumerated. Same as item 5. The four preview answers
    become `{ ...SELF_PROTOCOL, fork: FEATURE.fork - 1 }`.
12. B: grep 2 and the split objects were described wrongly. Holds: grep 2 finds 12 lines, only
    `Terminal.tsx:321` is a fork floor, and the other three named lines hold two objects each. Fixed
    in 5.2.
13. B: other readers of the strict schema were not named. Holds: `upgrade-steps.ts:323-331` returns
    null on a failed parse, and the daemon reaches the schema from five call sites. Fixed: a readers
    row in the 5.1 table and two rows in the 5.3 update table, based on those readers, no longer
    inferred.
14. B: places that report the protocol were missing, and the PM row gave a false reason. Holds:
    `connector/src/index.ts:26-28`, `component-versions.ts:332` and the `controlInfo` type at
    `daemon.ts:293`. The workspace sends `overview=list` over SSH with no protocol gate
    (`queries.ts:191-195`, `:251`). Fixed: three table rows, and the PM row now gives the real reason.

Still not verified in code: the strict PM launch refusal of `command_args`, how an official daemon
treats a fork-track database, and that future official builds keep a major-only handshake.

Two more reviews read the built change at `249ccf7f`, commits 1 to 6. Each finding was checked
again in code and fixed in its own commit, numbered on from the first reviews.

15. The legacy rule read two early pre-merge builds as official 28.37. Holds: `5929dd06c` (daemon
    0.5.10) and `235d18702` (daemon 0.5.11) report 28.37 with a fork feature of their own, while
    official 0.5.10 and 0.5.11 reported 28.36 and official first reported 28.37 in the 0.5.12 tree
    (`79c1fcb23`). D5 caught only 38 and above, so an N client offered them official 28.37 account
    command flags, and the D13 fail-safe would have refused them had they stayed raw. Fixed: a 0.5.x
    peer at exactly 37 whose release is 0.5.11 or older reads as pre-merge too (deviation 20).
16. The migration preflight browser fixture still compared the raw minor with fork 80 and 86.
    Holds: `web/test/dev/migration-preflight-fixture.tsx` read `protocol.minor >= 86` and
    `>= 80`, and its version reply now reports 28.46, so it never answered folder trust or the
    downgrade check while the app, reading fork 121, waited for them. Fixed: both read
    `supportsForkFeature` with `SKIP_DOWNGRADE_FEATURE` and `FOLDER_TRUST_FEATURE`, and both
    preview checks ran.
17. The floor check's raw minor test matched only `minor >=` and `minor >`, and only in product
    source, while D13 and 5.7 ask it to fail on any raw `minor` comparison with a literal of 37 or
    above. Holds: planted `p.minor < 90`, `90 <= p.minor` and `p.minor === 86` passed it, and it
    never saw item 16. Fixed: it matches every comparison operator with the minor on either side,
    across product source, tests, browser fixtures, the web plugins and scripts. Legacy files and
    one named loop over agent release numbers are exempt.
18. `docs/spec/connections/fork-api.md` said a selected release's fork 74 comes from its
    `HOST_CAPABILITIES.json`. Holds: that file states the application protocol only, and
    `cli/src/lib/host/shutdown/helper.ts` reads the counter from `FORK_CAPABILITIES.json` through
    `releasePeerProtocol`. The scripted rewording of 28.74 made the old parenthesis wrong. Fixed: the
    line names both files and the reader.
19. Comments above fork floor constants still called them application minors. Holds: 24 doc
    comments in the shared history and peer schemas and in web chat, with no number for grep 3 or
    the floor check to see, and `artifact-actions.ts` said a host below its application minor.
    Fixed: each now says the fork number, or the fork counter for the host, and the two notes that
    a later minor may add fields now say a later fork number.

## Deviations while building

Commit 3, the code half:

1. Grep 1 still finds raw reports of 28.109, 28.119 and 28.120 in tests outside
   `shared/test/fork/`: the handshake rows in `cli/test/connection/handshake.test.ts`, the legacy
   release trees in `cli/test/host/shutdown/helper.test.ts` and `cli/test/installation/host/remove.test.ts`,
   and `shared/test/host-shutdown.test.ts`. Each is what a legacy peer reports, never a floor, as D5
   intends. The floor check allows them because it matches the `28.n` text form, and these are
   objects.
2. Release metadata is read through a new `shared/src/fork/release.ts`, `releasePeerProtocol(host,
   forkText)`, and the CLI's `selectedHostProtocol(transport)` in
   `cli/src/lib/installation/host/helper.ts`. The design names what the offline gates read but no
   module for it. A fork file that is present but cannot be read or checked reads as fork 0, and an
   absent one reads by the legacy rule.
3. `fork/protocol.ts` gains the type `PeerVersionResponse`, the return type of `readPeerVersion`
   callers that keep the other fields of the reply.
4. The five remote and host update readers are checked by the floor check's reader test, not by a
   behavioural test of each.
5. The official e2e fixtures `web/e2e/fixtures/desktop-notifications.tsx` and `file-manager.tsx`
   seed `['version']` through `seedVersion`, as Appendix C lists. They are two more official files
   that differ, beside the readers of 5.1.
6. `cli/test/transport/posix-invariance.test.ts` reports application 28.46 by default, and its
   snapshot gains one command: the purge count step now reads `FORK_CAPABILITIES.json` beside
   `HOST_CAPABILITIES.json`.
7. A minimal fork.md entry for fork 121 is added with the code, because the floor check needs a
   record of every table number. The documentation half rewrote it with the Numbering section.
8. The producer check also finds `protocol:` followed by an expression holding `PROTOCOL_VERSION`,
   such as a ternary, which the grep 9 form missed. It found one more official test,
   `web/e2e/notification-navigation.test.ts`, allowed because the remote reader normalises it.
9. The Shut down engine reads `authority.peer`, so test doubles of the frontend authority carry a
   `peer` beside `version`.

Commit 3, the documentation half:

10. The rolling `CHANGELOG.md` line for the move of the fork minors above upstream's is replaced
    by the line for this change, not reworded, since the next release ships the counter and not
    the move. The join line loses its clause about 28.119 peers, which the new line covers, and
    the commit 2 line now says that release archives write the field.
11. The new section of `docs/spec/connections/fork-api.md` names the two merged legacy rules as
    "major 28, minor 119" and "minor 120", so grep 3 over `docs/spec` stays empty.
12. The display of D12 is left out of that section until commit 4 builds it.
13. `docs/acceptance/integration.md` gains its commit 3 entry in this commit, because every
    behaviour change records its acceptance in the same commit. The dated lines of D11 stay in
    commit 6.

Commit 4, the display:

14. The About text is built by a new `packages/desktop/src/about.ts`, `aboutPanelOptions`, so a test
    can check it without starting Electron. `main.ts` changes by one import and one call.
15. `puddle --version` shows a counter only on the CLI's own row and on a daemon row whose release
    states it in a `FORK_CAPABILITIES.json` naming the same release. It never shows a counter the
    legacy rule infers, since that is a reading for gates and not what the release states. The
    desktop row shows none, because its record keeps application only (D9), and the runtime row
    shows none.
16. Commit 4 also updates `docs/spec/clients/bootstrap.md`, `docs/spec/clients/cli.md`,
    `fork-api.md` and the acceptance record, where the About line and the inventory are described.
    The plan said CHANGELOG only.

Commits 5 and 6, the harness case and the records:

17. The harness case is in `packages/cli/e2e/windows-upgrade.test.ts`, whose zips A and B are both
    development builds of this tree, A at 0.6.4 and B at 0.6.1000, not an official 0.6.4 archive.
    After each step it checks `/api/version` and the CLI and daemon rows of `puddle --version`,
    and that the ledger entry of a release it names agrees with the tree. It has not run, because it
    needs two zips of this tree and this step builds no archive. The zips left in `dist-release`
    are older builds.
18. This design gets no D11 dated line, since section 1 defines the reading. Its header says it is
    built instead.
19. In each record the dated line follows the note of the 2026-12-30 renumbering where there is one.
    It does not say what a named build reported, because builds named before 2026-12-30 reported
    ten lower and builds after the switch report 28.46.

Review of the build:

20. D5 reads a 0.5.x peer at exactly 28.37 whose release is 0.5.0 to 0.5.11 as a pre-merge build,
    official 36 with fork 37, as `FORK_LEGACY.earlyPreMerge`. D5 said official 0.5.x never passed
    28.37 and took every 37 for official. The history shows two fork builds at 37 on releases whose
    official build reported 36. Official 0.5.12 and later at 37 still read as official 37.
