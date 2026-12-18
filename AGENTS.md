# AGENTS.md

Monorepo for `@cedarloom/vault` (`cvault`), the shared Hermes guard/configurator, and the `cedarloom-second-brain` and `cedarloom-wiki` plugin packs. Fixed stack: Hermes Agent + Obsidian + git on Linux and macOS (Windows is untested).

## Layout

- `cli/`: `@cedarloom/vault` TypeScript package (`cvault` CLI, Node >= 22, `yaml` sole runtime dependency).
- `hermes/`: canonical Hermes Python guard plugin, configurator, and shared guide (synced into both packs as real files by `pnpm manifests`).
- `hosts/`: `plugins.json` (single source of truth for lockstep version and both plugins) and `manifests.mjs` (generates root catalogs, per-pack manifests, `second-brain` `SessionStart` hooks, and syncs `hermes/`).
- `packs/second-brain/`: personal vault plugin pack (Claude Code, Codex, Antigravity, Copilot CLI).
- `packs/wiki/`: team wiki plugin pack (zero hooks).
- `site/`: shared Docusaurus documentation site (separate lockfile). Its tokens and fonts come from `@cedarloom/design-tokens`, pinned to a CedarLoom release.
- `test/`: Vitest suites and `test/hermes/` Python `unittest` suites.

## Commands

- `pnpm install`: installs root dev dependencies and the `cli/` workspace.
- `pnpm manifests`: generates the three root marketplace catalogs (`.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`, `.github/plugin/marketplace.json`), all per-pack manifests, the four `second-brain` `SessionStart` hook files, and syncs `hermes/` into both packs.
- `pnpm manifests:check`: fails with exit 1 if any generated or synced file differs or is missing, or if any symlink exists under `packs/`.
- `pnpm build`: compiles `cli/` with `tsc -p tsconfig.json`.
- `pnpm shrinkwrap`: updates `cli/npm-shrinkwrap.json`, the exact dependency tree the published package installs, from `cli/package.json` and the public npm registry, keeping the versions it already pins; run it after changing a dependency there and commit the file.
- `pnpm typecheck`: runs `tsc --noEmit -p cli/tsconfig.json`.
- `pnpm test`: runs Vitest suites under `test/`.
- `pnpm vt <path> '<name>'`: runs matching Vitest tests and fails if none match.
- `python3 -m unittest discover -s test/hermes -p 'test_*.py'`: runs Python guard tests.
- `node .github/scripts/strict-tsconfig.mjs`: verifies every tracked tsconfig keeps strict flags enabled.
- Before every push, after your last edit: run `pnpm manifests:check`, `pnpm build`, `node .github/scripts/strict-tsconfig.mjs`, `pnpm test`, and the Python unit tests. Never use `--no-verify`.

## Repo rules

- Strict TypeScript: keep `strict`, `noUncheckedIndexedAccess`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `verbatimModuleSyntax`, `erasableSyntaxOnly`, and `rewriteRelativeImportExtensions` enabled.
- Real files only: no symlinks inside `packs/` or `hermes/`. Codex skips symlinks when installing plugins.
- Do not place a `plugin.json` at the repository root.
- Edit `hosts/plugins.json` (or `hosts/manifests.mjs`), run `pnpm manifests`, and commit every generated file when changing plugin metadata, version, or hooks.
- Skill folder names must stay unique across both packs (Antigravity invokes skills as bare `/<name>`).
- Git hooks on vaults must stay enabled (never pass `-c core.hooksPath=/dev/null`).
- Every GitHub Action is pinned to a full commit SHA with its version comment; each job gets the least `permissions` it needs.
- No em dashes, no emojis, no AI attribution, and no maintainer lines in tracked text, commits, or pull requests. Never mention private organizations or repositories.

## CI deviations

- CI calls the shared `gates.yml` of LandinHaus/workflows for the pull request title only (`title.yml`, `pr-title-only: true`) and runs its other checks in `checks.yml`, a deviation from the CI checklist in LandinHaus/workflows [`docs/ci-conventions.md`](https://github.com/LandinHaus/workflows/blob/main/docs/ci-conventions.md), which asks for the full `gates.yml`. [CedarLoom/.github#49](https://github.com/CedarLoom/.github/issues/49) moves them to `gates.yml` after the docs pass.
