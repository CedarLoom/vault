# ADR-001: Greenfield knowledge-stack architecture

- Status: Accepted
- Date: 2026-12-17

## Context

Previously the CLI (`CedarLoom/vault`), personal vault pack (`CedarLoom/second-brain`), and team wiki pack (`CedarLoom/wiki`) lived in separate repositories with duplicated Hermes guides, brand assets, Docusaurus sites, and optional integration surfaces. Version `2.0.0` resets the stack into one repository with a smaller, verified contract.

## Decisions

1. **Single monorepo in `CedarLoom/vault`.** Consolidate `cli/`, `hermes/`, `hosts/`, `packs/second-brain/`, `packs/wiki/`, `brand/`, `docs/`, `site/`, and `test/` into `CedarLoom/vault` with lockstep versioning. Keeping `CedarLoom/vault` preserves npm OIDC trusted publishing for `@cedarloom/vault` and GitHub Pages under `https://cedarloom.github.io/vault/`.
2. **Fixed stack: Hermes Agent + Obsidian + git.** Target Linux and macOS (Windows is untested). Drop optional sync-service menus, messaging gateways, and Docker isolation guides. Git is the only sync mechanism; Hermes runs local scheduled jobs (`--deliver local`).
3. **Slim 7-command `cvault` write gateway.** Run on Node.js 22 LTS or later with `yaml` as the sole runtime dependency. Provide `init`, `note add`, `note append`, `note rewrite`, `source add`, `check`, and `commit` with exit codes `0|1|2|3`. Hold the local PID lock (`$CVAULT_HOME/vault.lock`) only across local write and commit operations, never across `git fetch` or `git push`. Never pass `-c core.hooksPath=/dev/null`.
4. **Typed presets over runtime schema files.** Define `personal` and `team` presets directly in TypeScript (`cli/src/presets.ts`) with flat YAML front matter validation instead of loading a per-vault schema file.
5. **`rg` and index notes over FTS5.** Agents search tracked Markdown directly with `rg` (or `git grep`) starting from `Home.md` (personal) or `index.md` (team wiki) rather than maintaining a SQLite FTS5 index.
6. **`pre-commit` plus fail-closed Python Hermes guard.** `cvault init` installs `.git/hooks/pre-commit` (`cvault check --staged`) to screen exact staged blobs (`git show :0:<path>`). For Hermes Agent, ship `cedarloom-guard` as a per-profile Python plugin (stdlib only) rather than shell hooks to avoid subprocess overhead and headless shell-hook allowlist skips. Wrap both `pre_tool_call` and `pre_llm_call` in `try/except BaseException` returning a non-empty `block` message, because Hermes does not fail closed on unhandled `pre_llm_call` exceptions. Use one shared host-wide multiplexed Hermes gateway (never pass `-p` to `gateway install`, `start`, `restart`, or `run`).
7. **`team`-only wiki.** Run `cedarloom-wiki` strictly in `team` mode (review branch + pull request + `wiki-checks.yml` CI reading `rules.md` from the base commit). Restrict `sources/` to screened UTF-8 `.md` files of 256 KB (262,144 bytes) or less added via `cvault source add`. Headless Hermes commits `note rewrite --yes` directly on the review branch; the pull request and CI are the human gate.
8. **Prose-note `second-brain`.** Use flat prose folders (`topics/`, `hubs/`, `decisions/`, `research/`, `daily/`) with `## Sources`, front matter `confidence`, and plain names only under `## Contacts`. Keep `inbox/` and `archive/` out of git. Wire a `SessionStart`-only capture hook (`hooks/hook.mjs`, zero subprocesses, zero writes).
9. **Four-host marketplace catalogs with no symlinks.** Generate `.claude-plugin/marketplace.json`, `.agents/plugins/marketplace.json`, `.github/plugin/marketplace.json`, per-pack manifests, and `second-brain` hook files from `hosts/plugins.json`. Antigravity installs each pack via its subfolder URL and invokes skills as bare `/<name>`, so skill folder names stay unique across both packs. Sync `hermes/` into both packs as real files because Codex skips symlinks when copying plugins. Do not place a `plugin.json` at the repository root.

## Consequences

- Fewer moving parts, one lockstep release, one brand copy, and one documentation site (`site/`).
- Changing `hermes/` or `hosts/plugins.json` requires running `pnpm manifests` and committing synced real copies; CI checks drift and rejects symlinks under `packs/`.
- If `cedarloom-guard` fails to import, Hermes skips it without registering hooks; each pack's `scripts/check.mjs` verifies plugin presence and configuration after setup.
