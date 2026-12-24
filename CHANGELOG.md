# Changelog

All notable changes are documented in this file using
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and
[Semantic Versioning](https://semver.org/).

## [0.13.1] - 2026-12-24

### Fixed

- **composer:** Keep word completions visible at the right edge (#67)

## [0.13.0] - 2026-12-22

### Added

- **prediction:** Complete full prompts you have sent before
- **stats:** Keep usage counts across restarts, split by suggestion type
- **prediction:** Correct single-letter typos in less common longer words

### Fixed

- **shell:** Mask more passwords and secrets in shell commands

## [0.12.0] - 2026-12-21

### Added

- **prediction:** Add opt-in phrase completion, vocabulary boosts and command-aware shell ranking

## [0.11.0] - 2026-12-20

### Added

- **commands:** Add private mode, shell history clearing, word management and stats
- **prose:** Add a personal dictionary, ignored words and independent correction controls
- **stats:** Count suggestions, acceptances and estimated keystrokes saved locally

## [0.10.11] - 2026-12-20

### Changed

- **composer:** Reuse cursor offsets and scan attachment marks once per redraw
- **learning:** Batch startup writes and skip unchanged prediction indexes

## [0.10.10] - 2026-12-20

### Fixed

- **install:** Remove retired Quill sources on upgrade
- **learning:** Retain processed IDs beyond 10,000 messages and learn in one pass
- **shell:** Exclude positional credentials from learning and suggestions

## [0.10.9] - 2026-11-29

### Fixed

- **learning:** Cap learned message IDs and re-backfill after re-enabling (#54)

## [0.10.8] - 2026-11-29

### Fixed

- **shell:** Mask openssl -k, sudo -S and --key secrets (#53)

## [0.10.7] - 2026-11-29

### Fixed

- **prose:** Mask keyword lines only when they look like code (#52)
- **prose:** Judge indented blocks before masking line-leading tokens (#51)

## [0.10.6] - 2026-11-29

### Changed

- **predictor:** Skip ranking candidates below the cut-off (#50)

### Fixed

- **predictor:** Require more evidence for weak next-word suggestions (#49)
- **composer:** Act on unpainted state for summon and accept, with review fixes (#48)

## [0.10.5] - 2026-11-28

### Fixed

- **options:** Warn when an action loses its default keys, with eval follow-ups (#43)

## [0.10.4] - 2026-11-28

### Fixed

- **options:** Warn and drop conflicting keys instead of failing to load (#40)

## [0.10.3] - 2026-11-28

### Fixed

- **predictor:** Cut wrong suggestions at complete words (#39)

## [0.10.2] - 2026-11-27

### Fixed

- **composer:** Address review findings for summon, picker placement and key validation (#38)

## [0.10.1] - 2026-11-27

### Fixed

- **composer:** Improve alternatives picker contrast (#37)

## [0.10.0] - 2026-11-27

### Added

- **composer:** Show an alternatives picker above the active word (#36)

## [0.9.2] - 2026-11-27

### Fixed

- **predictor:** Prefer supported and unambiguous spelling repairs (#35)

## [0.9.1] - 2026-11-27

### Fixed

- **predictor:** Require stronger confidence on weak two-letter prefixes (#33)

## [0.9.0] - 2026-11-27

### Added

- **composer:** Add opt-in suggestion alternatives (#32)

## [0.8.0] - 2026-11-27

### Added

- **predictor:** Reduce wrong suggestions and offer longer words after a complete word (#30)

## [0.7.1] - 2026-11-23

### Fixed

- **deps:** Require OpenCode 2.4.0 for OpenTUI 0.9 (#29)

## [0.7.0] - 2026-11-14

### Added

- **options:** Add minSuggestedWordLength (#22)

## [0.6.4] - 2026-11-08

### Fixed

- Harden shell secret masking and tighten predictor hot paths (#20)

## [0.6.3] - 2026-11-01

### Fixed

- **deps:** Support @opentui 0.8 on OpenCode >= 2.2.3 (#17)

## [0.6.2] - 2026-10-27

### Fixed

- **engines:** Require OpenCode >=2.2.0

## [0.6.1] - 2026-10-22

### Fixed

- **prediction:** Correct sentence-start casing, trigram scoring, and next-word filtering

## [0.6.0] - 2026-10-22

### Added

- **completion:** Learn hyphenated words, brand names, filenames and shell commands

## [0.5.2] - 2026-10-22

### Fixed

- **prediction:** Restore personal completion weight, next-word predictions, and slash-command prose

## [0.5.1] - 2026-10-22

### Fixed

- Harden learning persistence and release safety

## [0.5.0] - 2026-10-22

### Added

- **prediction:** Complete learned slash tokens and preserve prior weight

## [0.4.0] - 2026-10-21

### Added

- Add logical-line-end completion and suggestion cycling

## [0.3.4] - 2026-10-21

### Fixed

- Preserve learning exclusions across sync and restart

## [0.3.3] - 2026-10-21

### Fixed

- Keep learning when full, honor clear, and skip subagent sessions
- Hide suggestions that do not fit the cursor row

## [0.3.2] - 2026-10-21

### Added

- Predict words in composers holding attachments or pasted-text chips

## [0.3.1] - 2026-10-20

### Fixed

- **deps:** Require opentui 0.6 for opencode 2.1

## [0.3.0] - 2026-10-15

### Added

- **prediction:** Learn casing, hide fragments, and decay old counts

### Changed

- **learning:** Stop re-sorting sessions once the backfill is seeded

## [0.2.2] - 2026-10-15

### Changed

- **learning:** Read stored snapshots without store proxies

## [0.2.1] - 2026-10-13

### Fixed

- **prediction:** Guard typo corrections and learning races

## [0.2.0] - 2026-10-13

### Added

- **prediction:** Add safe typo correction and context repair

## [0.1.5] - 2026-10-10

### Fixed

- **tui:** Skip history-learning warning for opportunistic syncs

## [0.1.4] - 2026-10-10

### Fixed

- **tui:** Depend on opentui 0.5.x so npm cannot resolve 0.6.0

## [0.1.3] - 2026-10-10

### Fixed

- **tui:** Pin opentui peer dependencies to ^0.5.17 for arborist compatibility

## [0.1.2] - 2026-10-10

### Fixed

- Align peer dependencies with opencode to resolve npm ERESOLVE

## [0.1.1] - 2026-10-10

### Fixed

- **ci:** Handle root commit in commitlint range
- Add `@jsxImportSource @opentui/solid` pragma to the TUI entrypoint so npm cache compilation doesn't fall back to React.
- Constrain `@opentui/core` and `@opentui/solid` peer dependencies to `<0.6.0` with `peerDependenciesMeta` set to optional, preventing conflicting nested OpenTUI versions.
- Support `/quill clear` and `/quill reset` to wipe learned vocabulary and n-gram state.

## [0.1.0] - 2026-10-10

### Added

- Local word autocomplete and next-word prediction plugin for OpenCode V2.
- High-frequency English vocabulary prior derived from SUBTLEX word frequencies.
- Online absolute-discounting n-gram model learning from submitted session prompts.
- Inline ghost-text rendering at visual cursor with matching Ghost dim level (`0.55`).
- Safe acceptance (<kbd>Tab</kbd>, <kbd>→</kbd>) and dismissal (<kbd>Esc</kbd>) without draft submission.
- Prose-aware filtering suppressing suggestions in code, paths, URLs, and shell commands.
- `/quill` command and command palette action to toggle autocomplete.
- Local installer script, full test suite, CI workflows, and release tooling.

[0.13.1]: https://github.com/ozandogrultan/opencode-quill/compare/v0.13.0...v0.13.1
[0.13.0]: https://github.com/ozandogrultan/opencode-quill/compare/v0.12.0...v0.13.0
[0.12.0]: https://github.com/ozandogrultan/opencode-quill/compare/v0.11.0...v0.12.0
[0.11.0]: https://github.com/ozandogrultan/opencode-quill/compare/v0.10.11...v0.11.0
[0.10.11]: https://github.com/ozandogrultan/opencode-quill/compare/v0.10.10...v0.10.11
[0.10.10]: https://github.com/ozandogrultan/opencode-quill/compare/v0.10.9...v0.10.10
[0.10.9]: https://github.com/ozandogrultan/opencode-quill/compare/v0.10.8...v0.10.9
[0.10.8]: https://github.com/ozandogrultan/opencode-quill/compare/v0.10.7...v0.10.8
[0.10.7]: https://github.com/ozandogrultan/opencode-quill/compare/v0.10.6...v0.10.7
[0.10.6]: https://github.com/ozandogrultan/opencode-quill/compare/v0.10.5...v0.10.6
[0.10.5]: https://github.com/ozandogrultan/opencode-quill/compare/v0.10.4...v0.10.5
[0.10.4]: https://github.com/ozandogrultan/opencode-quill/compare/v0.10.3...v0.10.4
[0.10.3]: https://github.com/ozandogrultan/opencode-quill/compare/v0.10.2...v0.10.3
[0.10.2]: https://github.com/ozandogrultan/opencode-quill/compare/v0.10.1...v0.10.2
[0.10.1]: https://github.com/ozandogrultan/opencode-quill/compare/v0.10.0...v0.10.1
[0.10.0]: https://github.com/ozandogrultan/opencode-quill/compare/v0.9.2...v0.10.0
[0.9.2]: https://github.com/ozandogrultan/opencode-quill/compare/v0.9.1...v0.9.2
[0.9.1]: https://github.com/ozandogrultan/opencode-quill/compare/v0.9.0...v0.9.1
[0.9.0]: https://github.com/ozandogrultan/opencode-quill/compare/v0.8.0...v0.9.0
[0.8.0]: https://github.com/ozandogrultan/opencode-quill/compare/v0.7.1...v0.8.0
[0.7.1]: https://github.com/ozandogrultan/opencode-quill/compare/v0.7.0...v0.7.1
[0.7.0]: https://github.com/ozandogrultan/opencode-quill/compare/v0.6.4...v0.7.0
[0.6.4]: https://github.com/ozandogrultan/opencode-quill/compare/v0.6.3...v0.6.4
[0.6.3]: https://github.com/ozandogrultan/opencode-quill/compare/v0.6.2...v0.6.3
[0.6.2]: https://github.com/ozandogrultan/opencode-quill/compare/v0.6.1...v0.6.2
[0.6.1]: https://github.com/ozandogrultan/opencode-quill/compare/v0.6.0...v0.6.1
[0.6.0]: https://github.com/ozandogrultan/opencode-quill/compare/v0.5.2...v0.6.0
[0.5.2]: https://github.com/ozandogrultan/opencode-quill/compare/v0.5.1...v0.5.2
[0.5.1]: https://github.com/ozandogrultan/opencode-quill/compare/v0.5.0...v0.5.1
[0.5.0]: https://github.com/ozandogrultan/opencode-quill/compare/v0.4.0...v0.5.0
[0.4.0]: https://github.com/ozandogrultan/opencode-quill/compare/v0.3.4...v0.4.0
[0.3.4]: https://github.com/ozandogrultan/opencode-quill/compare/v0.3.3...v0.3.4
[0.3.3]: https://github.com/ozandogrultan/opencode-quill/compare/v0.3.2...v0.3.3
[0.3.2]: https://github.com/ozandogrultan/opencode-quill/compare/v0.3.1...v0.3.2
[0.3.1]: https://github.com/ozandogrultan/opencode-quill/compare/v0.3.0...v0.3.1
[0.3.0]: https://github.com/ozandogrultan/opencode-quill/compare/v0.2.2...v0.3.0
[0.2.2]: https://github.com/ozandogrultan/opencode-quill/compare/v0.2.1...v0.2.2
[0.2.1]: https://github.com/ozandogrultan/opencode-quill/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/ozandogrultan/opencode-quill/compare/v0.1.5...v0.2.0
[0.1.5]: https://github.com/ozandogrultan/opencode-quill/compare/v0.1.4...v0.1.5
[0.1.4]: https://github.com/ozandogrultan/opencode-quill/compare/v0.1.3...v0.1.4
[0.1.3]: https://github.com/ozandogrultan/opencode-quill/compare/v0.1.2...v0.1.3
[0.1.2]: https://github.com/ozandogrultan/opencode-quill/compare/v0.1.1...v0.1.2
[0.1.1]: https://github.com/ozandogrultan/opencode-quill/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/ozandogrultan/opencode-quill/releases/tag/v0.1.0
