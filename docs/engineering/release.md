# CI, packaging and release procedure

[Back to CLAUDE](../../CLAUDE.md)

CI runs only on pushed release tags (`v*`) or explicit check tags (`ci` or
`ci/**`), not ordinary branch pushes or pull requests. To check a commit without
releasing, use a unique tag such as `git tag ci/check-name <commit>` followed by
`git push origin ci/check-name`. CI tags never invoke release publishing.
Keep CI and release publication independent: a CI failure must not block publication
when the release packaging jobs pass.

Desktop release packaging uses `packages/desktop/scripts/package.mjs`: at most three
attempts for transient download failures, with 10/20-second backoff. It forces
`--publish never`, preserves signing/checksum validation and never retries permanent
packaging errors. Keep measured resource regression fixtures under daemon tests,
with their original report commit recorded, independent of removable reports.
The wrapper loads `packages/desktop/electron-builder.cjs`, extending the YAML
configuration with the locked Electron package's version and official checksums.
Keep `force: false` to select electron-builder's modern download options branch;
the legacy branch discards the supplied checksums. Never disable verification.

CI and release jobs install dependencies through `scripts/install-ci.mjs`, which
uses the running Node installation's bundled headers for native source builds.
Keep that header override scoped to installation so Electron packaging can use
its own headers; preserve the Linux release compiler and ABI settings.
Linux archive release jobs use a Rocky container with `--init` and
`procps-ng`. Run `scripts/check-runtime-test-host.mjs` before packaging and the
packaged runtime continuity test afterwards in the release workflow. Ordinary CI
retains archive smoke tests on its hosted Ubuntu runner. Detached fixture
services need actual orphan reaping; never accept a zombie PID/group as absent
or relax production lifetime checks to accommodate a container without an init.
Packaged continuity follows the archive's component manifest, installing the
published runtime before the daemon. Retained components use checksummed release
downloads from `GITHUB_REPOSITORY` (or `PUDDLE_REPO` for local acceptance); never
select an unpublished bundled component just to make the fixture pass.

The npm release job uses GitHub OIDC trusted publishing, with npm 11.21.0 and
job-scoped `id-token: write`; it never reads `NPM_TOKEN`. Configure the package's
trusted publisher for this repository and `release.yml`, with direct publishing
allowed and no environment name. Keep the source checkout on the triggering
release tag so npm provenance names the built commit. See SPEC §10 for recovery.

`CHANGELOG.md` in the repo root is the **rolling changelog for the next release**. Rules:

1. Every user-visible or behaviour-affecting change updates `CHANGELOG.md` **in the same commit/PR** as the change. Internal-only refactors with zero behaviour change may be skipped.
2. Keep one `## [Unreleased]` section grouped under `### Frontend`, `### Daemon`, `### Runtime` and `### Remote`, in that order. These component headings and their anchors are shared with the release-notes UI; preserve them. Within each component, nest the established change categories as `#### Added`, `#### Changed` and `#### Fixed`, in that order, omitting empty categories. Do not flatten the categories or replace the component headings. Put each user-visible item in its most relevant component once. Use one line per change, imperative mood, and reference the PR/issue when it exists.
3. **On publishing version X.Y.Z**:
   - Generate and review the canonical format 2 `release-manifest.json` with `node scripts/plan-release.mjs --version X.Y.Z --base v<previous-release> --components auto` (or `all` / an explicit component list). Release assets include canonical `release-manifest-v2.json` and a generated format 1 `release-manifest.json` for deployed clients; host archives embed both manifests for old installers. The first manifest-aware release must publish all components. CI validates the exact tag; frontend always publishes, skipped host components retain their previous versions. Compare changes against each component's last published tag, not merely the previous frontend release. Never omit shared protocol/build/helper changes without reviewing compatibility. See SPEC §10.
   - Append `X.Y.Z` and that release's exact protocol to `RELEASE_PROTOCOLS` in `packages/cli/src/lib/installation/component-versions.ts`; this immutable offline ledger identifies older installed components without executing them. Daemon archives also carry `CONNECTOR_PROTOCOL`; keep the historical connector lookup in that module accurate. The displayed `cN` suffix is informational and never enters CLI/desktop compatibility checks.
   - Retitle `## [Unreleased]` to `## [X.Y.Z] — YYYY-MM-DD`.
   - Copy the file to `docs/changelogs/vX.Y/<range>/CHANGELOG-vX.Y.Z.md` using the ten-patch range containing Z, e.g. `v0.6/00-09/CHANGELOG-v0.6.4.md`. Create missing directories, add new minor versions to the [release index](../changelogs/README.md) and verify with `node scripts/extract-changelog.mjs X.Y.Z`.
   - Reset the root `CHANGELOG.md` to the empty template (see the file's header comment), pointing at `docs/changelogs/` for history.
4. Never edit archived changelogs in `docs/changelogs/` except to fix factual errors.
