# Changelog

All notable changes to this project are documented here.
The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project uses [Semantic Versioning](https://semver.org/).

## [Unreleased]

## [0.3.0] - 2026-12-03

### Added

- `lib/**` is in the default `include`, and `lib/` is code tier on pull and counts toward the reload offer. Extensions import it with relative paths (`../lib/x.ts`), so a machine that pulled the extension without `lib/` failed to load it. A `gist-sync.json` that sets `include` keeps it, so add `lib/**` to it on a machine linked before this change. A config with no `include` key takes the new default.

### Changed

- The release workflow's publish step skips with a warning and a step summary when the `NPM_TOKEN` secret is empty, instead of failing with `ENEEDAUTH`. The run then ends green with nothing published, so check the warning.

## [0.2.0] - 2026-11-29

### Fixed

- A `gist-sync.json` that is not valid JSON, is not a JSON object, or has an invalid `gistId`, and a `gist-sync.state.json` that is unreadable or has an invalid shape, now stop the command with `BAD_CONFIG` and are left untouched. They used to read as empty, which dropped the linked `gistId` (so `init` would create a second gist), let `roots add` overwrite the file with defaults, and turned every file into a conflict when the state was lost. `init` reads the state before it creates a gist. Other config fields still fall back to their defaults one by one. The `checkOnStart` probe swallows the error like any other, so a corrupt config turns it off silently until the next command reports it.

### Added

- `blockedPackages` (local config, default `npm:@narumitw/pi-sync`): sources left out of `packages` in `settings.json` on push and pull, matched by name ignoring version or ref. Pull names what it dropped, and push, status and a pull that does not write `settings.json` warn when this machine's own settings still list one. The sync never uninstalls a package. `roots export` prints entries beyond the default. An existing config without the field gets the default, so `@narumitw/pi-sync` is blocked after upgrading unless you set `blockedPackages` to `[]`.
- Home paths in text files are stored as the placeholder `{{pi-gist-sync:home}}` and expanded to the receiving machine's home on pull, so one gist serves machines with different homes. Pull writes a file only when it would push back to the same bytes; otherwise it skips and reports it (this home already written out in the text, the token inside a longer name, or a home that cannot hold the token), and `homeExclude` pulls it as written. Upgrade every machine before the first push: an older version writes the token into files literally. Saved digests from before the upgrade are rebased for files that are unchanged locally, so a remote change to them pulls instead of conflicting. Applies to the agent dir and to roots. A file that already contains the placeholder text is withheld on push, `push` warns about other `/Users/<name>` or `/home/<name>` paths it cannot cover, and the new `homeExclude` config list keeps chosen files byte for byte. The first push after upgrading re-uploads files that name your home.
- `/gist-sync roots export` prints the `roots add` commands that recreate the configured roots on another machine, plus `include`, `exclude` and `homeExclude` entries that differ from the defaults.
- README section "Moving to another machine".
- Configurable roots for syncing selected files outside the agent dir under `@name/` paths. Root mappings stay local, and every pulled root file is approval-gated with its destination shown.
- `/gist-sync roots [add <name> <dir> <glob...> | remove <name>]`. `roots add` refuses a catch-all include on `~/.config`, `~/.ssh`, `~/.aws`, `~/.kube`, `~/.docker` and `~/.gnupg`.
- `status` and `pull` print a `roots add` hint for remote roots this machine has not configured.
- Top-level `@` names in the agent dir are reserved for roots.
- Default agent-dir patterns for `bin/**` and per-extension `*/settings.json`, plus exclusions for downloaded native binaries and per-machine/runtime files. New defaults apply to new configs only; an existing `gist-sync.json` keeps its lists.
- Native executables (ELF, Mach-O, PE) are skipped by magic bytes in every scan and on pull.
- Credential globs for `.netrc`, `.pgpass`, `.npmrc`, `.pypirc`, `.git-credentials`, Docker and kube configs, `*.pem`/`*.key`/`*.p12`/`*.pfx`, SSH keys and `gh/hosts.yml`, matched for a root file by its path under home too (so `config` in a root at `~/.kube` counts); scanner rules for base64 PEM keys, Docker `auth` fields and `.netrc` passwords.

### Changed

- The approval prompt lists every change in every tier; nothing is truncated. Agent-dir `bin/**` and any file with an execute bit are code tier; an executable `keybindings.json` or `themes/**` file loses its exemption and needs approval.
- On macOS and Windows, exclude globs match case-insensitively.
- A push that would take the gist past 300 files fails before any write.
- Manifest paths with non-ASCII spaces or blank filler letters, or that differ only in Unicode normal form, are rejected.
- `pull --dry-run` lists every change that needs approval, with each root file's destination.
- A backup dir that already exists gets a random suffix instead of silently dropping the backup.

## [0.1.0] - 2026-11-05

### Added

- `/gist-sync` command with `init`, `status`, `push`, `pull`, `scan`, `unlink` and `help`.
- Sync of the Pi agent dir (settings, keybindings, MCP and model config, instruction files, extensions, skills, prompts, themes, agents) through one multi-file secret GitHub Gist.
- Three-way planning per path with the last sync as the base, so a change made on only one side is never reverted and a change on both sides is reported as a conflict.
- `--dry-run` on `push` and `pull`, `--force` to resolve conflicts, `--prune` to apply remote deletions locally, `--yes` to skip the approval prompt.
- Timestamped backups under `gist-sync-backups/` of every file a pull overwrites or deletes, including a file that appeared while the approval prompt was open.
- Machine-local `settings.json` keys (`lastChangelogVersion`, `extensionChangelogVersions`, `sessionDir`, `shellPath`, `httpProxy`, `selfUpdateCommand`, `npmCommand`, `defaultProjectTrust`, `deviceId`, `trackingId`) are never pushed and are preserved on pull, also when the file has a BOM.
- Credential files and files flagged by the secret scanner are skipped by default; `credentials: "encrypt"` stores them with AES-256-GCM using a scrypt-derived key (N=2^17) split by HKDF, with the path bound into each ciphertext and digest.
- Signed manifests: with a passphrase, every push signs the whole manifest and a pull verifies it first. A machine that verified a gist once refuses an unsigned or unverifiable manifest, and a manifest older than the last sync is refused unless `--force` is given.
- Approval gate: a pull applies only `keybindings.json`, `themes/**` and display-only `settings.json` keys without asking. Everything else, including `mcp.json`, `models.json`, skills, agents, prompts, instruction files and other settings keys, is listed by tier with a SHA-256 of the content and needs a yes (`--yes` skips it). A caller that passes no confirm handler is refused.
- `init` accepts a gist ID or gist.github.com URL, asks before linking a gist owned by another account (`--yes` skips), and a push to a public gist is refused.
- Unknown flags and extra arguments are rejected before anything runs.
- Secret scanner for token, JWT, URL-password, private-key and `key = value` patterns. It ignores NUL bytes and decodes JSON escapes before matching.
- Pi's own `trust.json`, `oauth.json` and `crashes.json` are never synced, and credential globs match at any depth and in any letter case.
- Path checks on manifest paths (traversal, control and invisible characters, Windows device names, length, depth, entry count) and digest verification of every file to be written before any file is written. Pulled files lose group and world write bits and setuid bits, and credentials are written 0600.
- Binary and whitespace-only files stored as base64, empty files recorded in the manifest only, and `/` in paths encoded so the flat gist namespace works.
- `push` re-reads the gist right before writing and aborts with a conflict error if another push landed meanwhile. A gist has no conditional write, so this narrows the race but cannot close it.
- Optional `checkOnStart` notification on Pi startup when the gist has changes you have not pulled; it never prompts and gives up after 5 s.
- Token lookup from `PI_GIST_SYNC_TOKEN`, `GH_TOKEN`, `GITHUB_TOKEN`, then `gh auth token`.
- Zero runtime dependencies.

[Unreleased]: https://github.com/moimikey/pi-gist-sync/compare/v0.3.0...HEAD
[0.3.0]: https://github.com/moimikey/pi-gist-sync/compare/v0.2.0...v0.3.0
[0.2.0]: https://github.com/moimikey/pi-gist-sync/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/moimikey/pi-gist-sync/releases/tag/v0.1.0
