# AGENTS.md

## Commands

- `pnpm install`: installs the dev dependencies of the tests.
- `pnpm manifests`: generates the four host manifests, the marketplace and the four hook files from `hosts/plugin.json`.
- `pnpm manifests --check`: fails when a generated manifest, marketplace or hook file differs from `hosts/plugin.json`.
- `pnpm -r build`: builds the TypeScript packages in `packages/` to their `dist/`. The commands of the `sb` cli register in `packages/cli/src/index.ts`.
- `pnpm test`: the manifest lint and the tests of the scripts and packages, under Vitest. CI builds the packages and runs it in `.github/workflows/checks.yml` on Node.js 26, on Linux for every pull request and push to main. No CI job runs on macOS.
- `pnpm vt <path> '<name>'`: runs the tests whose file path contains `<path>` and whose name contains `<name>`, and fails unless a test passed and none failed. Check a single test with it: `vitest run -t` exits 0 when no test matches.
- Before every push, after your last edit: run `pnpm -r build`, then `pnpm test`, as CI does. Never use `--no-verify`.
- Don't poll CI: wait with `gh pr checks --watch --interval 30`.

- Repo rules names what is critical or elevated here beyond the generic risk classes.
- Tests follow the Tests section.
- Every change keeps the targets under Every change considers working. Before changing an area with a footgun doc, read that doc.

## Repo rules

- Only `packages/core` writes the vault: new code writes through it, and the CLI, MCP server, HTTP server, hooks and skills call its functions. The hooks and skills that write the vault today do so until they move into the core ([ADR-002](docs/adr/002-one-write-gateway.md)).
- Writes through the core are additive. Tick, supersede, alias, forget and health fixes are the only in-place edits, each behind a `preview` and `--yes`, apart from the block ids `sb migrate vault` adds to agent lines, behind its `--dry-run` and its backup archive.
- The archive moves of inbox files, by `sb daily apply`, a Health answer and its undo, run under the vault lock and never replace a file; each run's moves get one empty commit whose subject names no file.
- Critical:
  - A change to where an existing vault write lands: which file, or where in it.
  - A change that adds or alters a move, a delete or an in-place edit in the vault, or weakens its preview or `--yes`. The vault holds the user's notes. A write that replaces its file through a temp file and a rename is that write, not a move or a delete.
  - A change to the people policy: the consent check and forget.
  - A change to the write guard: parsing, validation, the lock, block ids, the source check, the batch commit to the vault's git repository and the `PreToolUse` guard hook.
  - A change to which rule the rules screen applies, to an inbox file or a write.
  - A change that loosens a path or line check.
  - A change that adds or alters a write, a move or a delete in the exports folder. Another assistant writes there; the plugin moves its files to `_done/` and writes only `topics.txt`.
  - A change that lets a session pointer, a log line or a note carry transcript or file content.
  - A change that adds or alters a vault write that Elevated does not name, such as one outside `packages/core`.
- Elevated, for a note outside `inbox/` and `archive/`, and only when the change's tests run it against a scratch `HOME` and vault (else critical): an additive write through `packages/core`, such as a note it creates when missing or lines it appends.
- Every action is pinned to a full commit SHA with its version comment; each job gets the least `permissions` it needs.
- No em dashes or emojis in tracked text.

## Tests

- Add a test only when it fails with the change reverted, hardcodes its expected values and runs at the layer that owns the behavior.
- Tests run against a scratch `HOME` and vault, never against the real config or vault.

## Every change considers

- Targets: the plugin installs alone in Claude Code, Codex, Antigravity and Copilot CLI. `.claude-plugin/` holds the Claude Code manifest and the marketplace, `.codex-plugin/` the Codex manifest, `.antigravity-plugin/` the Antigravity manifest, `.github/plugin/` the Copilot CLI manifest. `hooks/hooks.json` loads in Claude Code, `hooks/codex.json` in Codex, `hooks.json` at the root in Antigravity, which reads hooks from no other path, and `hooks/copilot.json` in Copilot CLI. Copilot CLI reads `.github/plugin/plugin.json` before `.claude-plugin/plugin.json`; without its `hooks` field it would load another host's hooks file.
- Targets: Node.js 26 or later on Linux and macOS. Windows is untested.
- The plugin uses CedarLoom when present and never requires it.
- Only the install steps of brain-setup install software, each right after the user's yes; the plugin installs nothing at run time.
- The CedarLoom brand tokens and fonts are an unchanged copy in `brand/`, from the CedarLoom/cedarloom commit that `brand/README.md` names.
- One config folder (`$SECOND_BRAIN_HOME`) names one vault. No command reads two vaults.
- The vault holds the user's notes: code creates what is missing and never overwrites or deletes a line or file there, apart from the in-place edits of Repo rules.
- Edit `hosts/plugin.json` (or `hosts/manifests.mjs`), run `pnpm manifests` and commit every generated file when changing a manifest's name, version, paths or hooks.
- Clean slate: a change that replaces something removes the old form with every reference to it. No shims, fallbacks to old paths or formats, or commented-out code.
- The vault path check in `packages/core/src/vault.ts`: [macOS privacy block](docs/agents/macos-privacy.md).

## Pointers

- [README](README.md): the user docs and the vault layout.
- Commit subjects and pull request titles: [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/).
