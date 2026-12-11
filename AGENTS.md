# AGENTS.md

## Commands

Commands run on the host. The dev container in `.devcontainer/` holds the toolchain for a contributor who wants it isolated: `devcontainer up --docker-path podman --workspace-folder .`, then `devcontainer exec --docker-path podman --workspace-folder . <command>`, starting with `pnpm install`. The container mounts the project read-only and keeps `node_modules` in its own volume: edits, dependency changes and git stay on the host. Start it with the `devcontainer` CLI, not from an editor: an editor that attaches forwards host credentials such as its SSH agent. An agent starts the container only when `git diff --quiet origin/main -- .devcontainer` passes, since that config decides what the container mounts and what runs on the host.

- `pnpm install`: installs the dev dependencies of the tests.
- `pnpm -r build`: builds the TypeScript packages in `packages/` to their `dist/`. It runs on the host: the dev container's read-only mount cannot hold `dist/`. The commands of the `sb` cli register in `packages/cli/src/index.ts`.
- `pnpm test`: the changed-files check, the manifest lint and the tests of the scripts and packages, under Vitest. CI builds the packages and runs it in `.github/workflows/checks.yml` on Node.js 24, on Linux for every pull request and push to main. No CI job runs on macOS.
- `pnpm vt <path> '<name>'`: runs the tests whose file path contains `<path>` and whose name contains `<name>`, and fails unless a test passed and none failed. Check a single test with it: `vitest run -t` exits 0 when no test matches.
- Before every push, after your last edit: run the changed-files check that Commands names. Never use `--no-verify`.
- Don't poll CI: wait with `gh pr checks --watch --interval 30`.

- Repo rules names what is critical or elevated here beyond the generic risk classes.
- Tests follow the Tests section.
- Every change keeps the targets under Every change considers working. Before changing an area with a footgun doc, read that doc.

## Repo rules

- Critical:
  - A script or hook change that adds or alters a move or a delete in the vault, other than in a call to `update`. The vault holds the user's notes.
  - A change to the code of the vault write guard: `writeNew` and `ensureVault` in `scripts/vault.mjs`; `update`, `readNote`, `writeAll`, `addLines` and `homeChange` in `scripts/daily.mjs`.
  - A change that loosens a path or line check in `scripts/daily.mjs`, such as in `checkPlan`, `inside` or `isNotePath`.
  - A script or hook change that adds or alters a write in the vault other than the ones the elevated items name. Examples: changing or removing a note's lines, or appending outside `update`, as to `skipped.log`.
  - A script or hook change that adds or alters a write, a move or a delete in the exports folder. Another assistant writes there; the plugin moves its files to `_done/` and writes only `topics.txt`.
  - A change that lets a session pointer, a log line or a note carry transcript or file content.
  - A change to which rule `node scripts/rules.mjs screen` applies to an inbox file.
- Elevated, for a note outside `inbox/` and `archive/`, and only when the change's tests run it against a scratch `HOME` (else critical):
  - A new entry in `FILES` of `scripts/vault.mjs`, which `ensureVault` creates when it is missing.
  - A script or hook change that creates a missing note or adds lines through `update` with `addLines` or `homeChange`.
- Every action is pinned to a full commit SHA with its version comment; each job gets the least `permissions` it needs.
- No em dashes or emojis in tracked text.

## Tests

- Add a test only when it fails with the change reverted, hardcodes its expected values and runs at the layer that owns the behavior.
- Tests run the scripts as child processes with a scratch `HOME`, never against the real config or vault.

## Every change considers

- Targets: the plugin installs alone in Claude Code, Codex, Antigravity and Copilot CLI. `.claude-plugin/` holds the Claude Code manifest and the marketplace, `.codex-plugin/` the Codex manifest, `.antigravity-plugin/` the Antigravity manifest, `.github/plugin/` the Copilot CLI manifest. `hooks/hooks.json` loads in Claude Code, `hooks/codex.json` in Codex, `hooks.json` at the root in Antigravity, which reads hooks from no other path, and `hooks/copilot.json` in Copilot CLI. Copilot CLI reads `.github/plugin/plugin.json` before `.claude-plugin/plugin.json`; without its `hooks` field it would load another host's hooks file.
- Targets: Node.js 24 or later on Linux and macOS. Windows is untested.
- The plugin uses CedarLoom when present and never requires it.
- Scripts and hooks run on Node.js alone and need no install or build step. Only `scripts/tools.mjs install` and `scripts/obsidian.mjs plugins` install software, each after the user's yes in brain-setup. Dependencies are allowed as copies in `vendor/`, each with its license file, at the version that `package.json` pins; `node .github/scripts/vendor-libs.mjs` refreshes them. The CedarLoom brand tokens and fonts are an unchanged copy in `brand/`, from the CedarLoom/cedarloom commit that `brand/README.md` names. Tests and the build of `packages/` may use the other dev dependencies in `package.json`.
- One config folder (`$SECOND_BRAIN_HOME`) names one vault. No command reads two vaults. `scripts/vault.mjs` reads the config and creates the vault.
- The vault holds the user's notes: a script creates what is missing and never overwrites or deletes a file there.
- A change to a manifest's name, version or paths changes all four manifests and the marketplace in the same pull request.
- Clean slate: a change that replaces something removes the old form with every reference to it. No shims, fallbacks to old paths or formats, or commented-out code.
- The vault path check in `scripts/vault.mjs`: [macOS privacy block](docs/agents/macos-privacy.md).

## Pointers

- [README](README.md): the user docs and the vault layout.
- Commit subjects and pull request titles: [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/).
