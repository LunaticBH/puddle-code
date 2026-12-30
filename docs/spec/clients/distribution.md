# Release manifests, packaging and installers

[Back to SPEC](../../../SPEC.md)

**Selective component releases (application 26.2).** Release tags remain one
version sequence; frontend (CLI/web/desktop) publishes at every tag, while daemon
and runtime may retain their most recent published versions. The committed
`release-manifest.json` uses format 2 and names the tag and the three component
versions with `frontend` as the client component. Releases publish this canonical
manifest as `release-manifest-v2.json` alongside a generated format 1
`release-manifest.json` compatibility asset, so deployed clients can still discover
upgrades. Current readers prefer an advertised v2 asset and normalize archived
format 1 manifests. New host archives embed both manifests so older installers can still validate them.
References cannot point forward; asset locations derive from those versions and
the trusted repository. Host executables continue to share an archive
when either host component publishes; its embedded manifest prevents selection of
an unpublished component. A frontend-only tag omits host archives entirely.
The manifest does not bypass protocol, checksum, admission or exact update approval.

`node scripts/plan-release.mjs --version X.Y.Z --base vA.B.C --components auto`
prepares the manifest before tagging. Automatic selection compares each host
component with its own last published tag using shipped bundle import closures,
with conservative shared dependency/build/helper handling. Version-only package
bumps and documentation do not require host publication. `--components all` or an
explicit comma-separated list overrides selection; frontend is always included.
`--dry-run` prints the plan without changing it. Review and commit the manifest
with the release version/changelog. CI requires an exact version match and skips
host archive jobs' build/continuity/ABI steps when neither host component publishes.
Packaged continuity installs the manifest's published runtime before its daemon,
fetching retained component versions through the checksum-verifying installer
from the workflow repository (`PUDDLE_REPO` for local acceptance). It verifies
owner continuity and independent selector repairs with those actual versions.

The first manifest-aware release publishes all components. New readers accept
legacy releases without a manifest; an advertised manifest that fails validation
or retrieval is an error, never permission to fall back. Later selective releases
require clients to have crossed that transition. Existing installed owners keep
running; release-number skew alone never triggers replacement. Old strict catalogue
readers receive only the old shape; new fields require explicit opt-in and protocol
26.2 support. A legacy unified offer is suppressed on new hosts when components
have diverged. Explicit `daemon@X` or `runtime@X` requests fail if that component
was not published at X. Versionless discovery resolves each component separately,
not the global tag. Build-time pins come from the manifest, including offline
bootstrap defaults. Fresh network daemon bootstrap installs its accompanying
published runtime first when necessary, without replacing an existing runtime pin.
The embedded shell installer also reads bounded per-component version pointers;
legacy pointer absence retains the old all-components interpretation. Direct
bootstrap of a selective daemon without its required runtime refuses safely and
directs the caller to use an updated frontend.

- **CI triggers**: `.github/workflows/ci.yml` runs only when a release tag (`v*`) or explicit CI tag (`ci` or `ci/**`, for example `ci/check-name`) is pushed. Ordinary branch pushes and pull requests do not start CI. CI tags check the tagged commit without publishing; the release workflow continues to run only for `v*` tags. CI and release publication remain independent: failed CI does not block publishing when the release packaging jobs pass.
- **CI dependency installation**: CI and release jobs use `scripts/install-ci.mjs` for frozen-lockfile installs. It checks and selects the headers bundled with the running Node installation, so a failed native-addon prebuild download can fall back to compilation without downloading Node headers again. The override applies only to dependency installation; Electron packaging retains its own header selection and Linux releases retain their compiler and ABI settings.
- **npm publishing**: the `npm-publish` job in `.github/workflows/release.yml` publishes `@puddle-code/cli` after the GitHub release succeeds. It uses GitHub OIDC trusted publishing with job-scoped `id-token: write`, npm 11.21.0 (Node 22's bundled npm 10 lacks this support), public access and provenance; no `NPM_TOKEN` secret is consumed. In the npm package settings, add a GitHub trusted publisher whose owner and repository exactly match `packages/cli/package.json`'s `repository.url`, whose workflow filename is `release.yml`, whose environment is empty, and whose allowed actions include direct `npm publish`. Registering provenance alone does not grant publishing access. Configure the publisher before the next release; see [npm's trusted publishing instructions](https://docs.npmjs.com/trusted-publishers/).
- **npm recovery**: after correcting npm settings, retry only the failed npm job from a release that already contains the trusted-publishing workflow. Rerunning an older Actions run still uses its old workflow, including `NPM_TOKEN` authentication; workflow changes require a new release tag to take effect. Keep the checkout on the triggering tag, and require the CLI package version to match that tag before building. npm derives provenance source metadata from the triggering workflow ref and SHA, so a manual run on `main` must not silently check out and publish a different old tag. Existing npm versions are immutable; never move an existing release tag to repair its workflow.
- **Release artefact**: self-contained per-platform tarballs (`puddled-v<X.Y.Z>-<os>-<arch>.tar.gz`; currently linux-x64, linux-arm64, and darwin-arm64 — darwin-x64 is unpublished while GitHub's Intel runners queue too slowly to block releases on) published on GitHub Releases with a checksums file. Each contains a pinned Node runtime, the bundled daemon, prebuilt `node-pty` binaries, and plain `VERSION`/`PROTOCOL` metadata — no Node, npm, or compiler is assumed on the host; only libc and `git`, and `puddle --version` can inventory an offline daemon without starting it. Linux native modules are source-built inside a glibc 2.28 container (RHEL/Rocky 8 floor), rather than inheriting the hosted runner's newer ABI; node-gyp uses Rocky's Python 3.11 and GCC Toolset 14 for current Python/C++ syntax, with the toolset runtime linked statically. The release workflow inspects every staged `.node` file and rejects a glibc requirement above 2.28 or a dynamic GCC Toolset runtime before publishing. The web UI assets ship inside both CLI distributions (the command is `puddle`), so `puddle upgrade cli` refreshes the UI on the client through its original installation channel, touching no host.
- **Install location**: entirely under the home directory, never sudo: fresh immutable generations at `~/.puddle/bin/versions/<release>~<generation>/`, selected by `~/.puddle/bin/current`. The embedded installer reuses the standalone CLI installer's lock, staging and atomic symlink replacement pattern. Healthy selected or legacy fixed-version trees can be reused; failed validation and `--force` stage a fresh generation, preserving all published files. Failed staging leaves the selection intact. Old generations remain until reference-aware collection is implemented. A killed installer leaves a fail-closed lock for explicit recovery. Version discovery reads `VERSION` without executing a service. The production backend still interrupts/resumes sessions when its daemon restarts; the persistent-runtime coordinator, coordinated multi-component activation and migration-aware rollback remain under development. Removal follows the component/data confirmations above.
- **Standalone CLI distribution**: `puddle-cli-v<X.Y.Z>-<os>-<arch>.tar.gz` ships on the same release matrix as the daemon (linux-x64, linux-arm64, darwin-arm64). `scripts/build-cli-tarball.mjs` packages the existing CLI bundle, web assets, both embedded installers and host-control helper with the pinned runtime shared through `scripts/lib/node-runtime.mjs`. It needs no installed Node/npm; npm remains an optional channel. `scripts/install-cli.sh` verifies downloaded archives against release SHA256SUMS, smoke-tests the bundle before activation, and installs without sudo under `${XDG_DATA_HOME:-~/.local/share}/puddle/cli` (override `PUDDLE_CLI_HOME` or `--prefix`), with a wrapper in `~/.local/bin` (override `--bin-dir`). It prints PATH guidance and refuses to replace unrelated launchers. Installation metadata identifies the actual running script/runtime; extracted but unmanaged archives cannot accidentally upgrade/remove a separate npm installation. Installs are serialised by an installation lock and activate a fresh immutable tree through an atomic `current` symlink replacement. Old trees remain so running frontends retain their assets, including same-version reinstalls; removal deletes the standalone tree after confirmation. `--version` pins upgrades/downgrades; local `--tarball` plus optional `--sums` supports offline tests (omitting local checksums emits a warning). CI exercises installation, inventory/help, explicit/latest upgrades, failure preservation and removal with neither Node nor npm on PATH. Its isolated PATH includes required system utilities (including gzip for GNU tar), invoked through wrappers at their original paths so macOS can locate its versioned Perl scripts.
- **Public installer**: the trusted app image and new GitHub releases publish only `/install.sh`, rendered from `scripts/install-cli.sh`, to install the CLI. Users install daemon and desktop components through `puddle install daemon [user@host]` and `puddle install desktop`; first local/SSH connections still bootstrap missing daemons automatically using the embedded `scripts/install.sh` and GitHub daemon archives. The internal daemon script is never published as an installer asset. `/install-cli.sh` and `/install-daemon.sh` are removed, and staging prunes old copies. Installer URLs never use the SPA HTML fallback; removed/missing URLs return 404. The public script uses `text/plain` and `Cache-Control: no-store`. `scripts/stage-installers.mjs` bakes the release repository from CLI package metadata or the app's optional `PUDDLE_REPO` build argument. Every app rebuild refreshes the script from that checkout; it resolves the latest release when run, so only installer/repository changes require an app rebuild. GitHub Releases still host the binary archives and SHA256SUMS; new CLI archives must be published before the online installer can fetch them. Desktop remains independent of an installed CLI at runtime, with its existing embedded daemon bootstrap and self-updater.
