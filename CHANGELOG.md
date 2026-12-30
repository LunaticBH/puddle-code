<!--
Rolling changelog for the NEXT release. Governance lives in CLAUDE.md §"Changelog discipline".
On publish: retitle [Unreleased] to [X.Y.Z] — date, archive a copy to
docs/changelogs/vX.Y/<range>/CHANGELOG-vX.Y.Z.md, then reset this file to this template.
Past releases: see docs/changelogs/.
-->

# Changelog

## [Unreleased]

### Frontend

#### Added

- Build and install CLI, daemon, runtime and desktop components from local checkouts, Git revisions or explicitly warned package files, including replacement builds of the same version. Bare `puddle build` and `puddle install` handle all four components from the current checkout.

- Open an agent pane immediately and let users draft a message while the session starts. Insert the draft into the new terminal when ready.
- Show automatic Git tag, commit and dirty build labels in version output and desktop About without changing release identity or protocol compatibility.

#### Fixed

- Install source-built daemon and runtime archives using their display labels in smoke tests while preserving release identity and protocol checks.

- Open terminal and Ripple file references containing spaces, punctuation and Unicode with Command/Ctrl-click.
- Preserve 44px touch targets for mobile session creation buttons under compact typography.
- Show the public Guide page name in the browser title using the shared page-and-host format.
- Render complete terminal and Ripple equations with spaced scripted factors and floor or ceiling brackets inside scripts.
- Render gradient norms written with plain double pipes as one formula, including subscripts and powers.
- Render complete terminal equations with transposes, braced scripts, named functions, and semicolon-separated vectors.
- Typeset terminal equations with Unicode modifier letters, Greek and mathematical letters, ASCII operators between operands, and complete drawn boxes around equations or stacked fractions.
- Recognise accents, primes, roots, logic and set notation, additional operators and integrals, vulgar fractions, and implicit products in terminal maths and Ripple.

### Daemon

#### Changed

- Skip redundant Git fetches for shared checkouts, coalesce project refreshes and concurrent login checks, and detect ready runtimes sooner.

#### Fixed

- Allow Puddlang to run on hosts that provide the required Node module APIs regardless of the bundled Node patch release.

### Runtime

#### Changed

- Check for the Codex app server more frequently during its first second of startup.

#### Fixed

- Keep both Codex chats writable after `/fork`, `/new` and `/clear` on compatible builds including 0.171.0.
- Allow compatible Claude Code, Codex, Gemini CLI and OpenCode builds to use native and headless integrations regardless of the release used to test them.
- Accept compatible Claude background workers through supervisor protocol 1 without requiring a specific CLI patch release.
- Wait briefly for host-memory ledger writer contention before launching a runtime, retaining exact launch ownership and rechecking authority before dispatch.
- Wait briefly for unresolved host-memory admission when loading initial Huddle source, while retaining immediate refusal for exhausted capacity.
