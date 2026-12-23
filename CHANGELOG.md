# Changelog

All notable changes to this project are recorded here. Every tool shares one tag series, so they share this file.

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Each version is deployed by pushing its `v*` tag (see [docs/deploy.md](docs/deploy.md)).

## [Unreleased]

## [1.2.3] - 2026-12-22

### Changed

- Deploys: CI's `deploy` job reaches core-services by the name `apps` instead of its LAN IP. The runner must resolve that name and have its host key in `known_hosts`.
- Docs: `docs/deploy.md` describes the CI runner as the deploy path in use, with the timer as the planned switch.

## [1.2.2] - 2026-12-21

### Fixed

- Deploys: CI's `deploy` job on the self-hosted runner is back. 1.2.0 removed it in favor of a server-pull timer that was never installed, so 1.2.1 did not deploy.

## [1.2.1] - 2026-12-21

### Changed

- Storyvoice: the Piper worker pool owns the crash retry and worker replacement; no behavior change.
- Storyvoice: read-aloud reader logic moved into `readaloud-core.js` with unit tests.
- Storyvoice: JS and Python sentence splitters share one set of test cases.

## [1.2.0] - 2026-12-19

### Added

- Storyvoice: a warm Piper worker keeps every installed Piper voice loaded between jobs (`SV_PIPER_WORKER=1`, the image default), so jobs skip the model load.

### Changed

- Storyvoice: if the warm worker crashes mid-job, the job is retried once as its own Piper process within its original 20 minutes. After 3 crashes in a row the server falls back to one Piper process per job until it restarts.
- Deploys run only through the server-pull timer. CI checks every PR and push but no longer deploys.

### Fixed

- Picker: a pick still animating is dropped when the list is reset or cleared.

## [1.1.0] - 2026-12-13

### Added

- Storyvoice: Kokoro voices alongside Piper.
- Picker: decay, distance weighting from a starting point, and CSV import.
- Tag-driven server-pull deployments.
- CI runs the tool tests, container startup checks, and Kokoro unit tests.
- New icons.

### Changed

- Picker: sets and history use stable IDs (existing data is migrated).
- Tool styles and browser helpers are shared in one place.
- Assets are built and version-stamped inside Docker.
- Passphrase word list is cached for offline use.
- Storyvoice: Kokoro sizes its threads from fractional `SV_CPUS`.
- Storyvoice: a cancelled job gives back its rate-limit slot only if the cancel came within `SV_CANCEL_REFUND_SECONDS` (default 30) of the start.

### Fixed

- Storyvoice: hardened jobs, audio playback, and handling of sidecar downtime.
- Storyvoice: unfinished audio stays private.
- Storyvoice: Kokoro import output no longer leaks into the PCM stream.
- Storyvoice: previews are trimmed by Unicode code point.
- Picker: imports keep their origins, and history stays tied to the starting set.
- Dice Roller and Coin Flip: hardened rolls and flips.
- Meme Builder: image drops and keyboard editing work again.
- Tip Calculator: the selected rounding mode is kept.

## [1.0.0] - 2026-12-08

### Added

- First tagged release: Weighted Picker, Passphrase Generator, Key Generator, Tip Calculator, Dice Roller, Coin Flip, and Meme Builder.
- Storyvoice text-to-MP3 tool with Piper voices.
- Installable PWA with offline support through a service worker.
- Sidebar shell with a copper theme and semantic color tokens.
- CI checks and automatic deploys with rollback.

[Unreleased]: https://github.com/joshespi/random-tools/compare/v1.2.3...HEAD
[1.2.3]: https://github.com/joshespi/random-tools/compare/v1.2.2...v1.2.3
[1.2.2]: https://github.com/joshespi/random-tools/compare/v1.2.1...v1.2.2
[1.2.1]: https://github.com/joshespi/random-tools/compare/v1.2.0...v1.2.1
[1.2.0]: https://github.com/joshespi/random-tools/compare/v1.1.0...v1.2.0
[1.1.0]: https://github.com/joshespi/random-tools/compare/v1.0.0...v1.1.0
[1.0.0]: https://github.com/joshespi/random-tools/releases/tag/v1.0.0
