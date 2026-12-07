# AGENTS.md

second-brain is one plugin for Claude Code, Codex and Gemini CLI, at the repository root. `.claude-plugin/` holds the Claude Code manifest and the marketplace, `.codex-plugin/` the Codex manifest, `gemini-extension.json` the Gemini CLI manifest. `skills/` holds the skills, `hooks/` the hooks and their scripts (`hooks.json` loads in Claude Code and Gemini CLI, `codex.json` in Codex), `scripts/` the scripts. `scripts/vault.mjs` reads the config and creates the vault.

## Commands

- `node --test test/*.test.mjs`: the manifest lint and the scripts' tests. CI runs it in `.github/workflows/checks.yml` on Linux and macOS, Node.js 22.

Run it after your last edit, right before every push. Never use `--no-verify`. Don't poll CI: wait with `gh pr checks --watch --interval 30`.

## Every change considers

- Scope: the plugin installs alone in each of the three agents. It uses CedarLoom when present and never requires it.
- Scripts and hooks run on Node.js alone and install nothing: no dependencies, no build step.
- One config folder (`$SECOND_BRAIN_HOME`) names one vault. No command reads two vaults.
- The vault holds the user's notes: a script creates what is missing and never overwrites or deletes a file there.
- A change to a manifest's name, version or paths changes all three manifests and the marketplace in the same pull request.
- Clean slate: a change that replaces something removes the old form with every reference to it. No shims, fallbacks to old paths or formats, or commented-out code.
- Linux and macOS are supported; Windows is untested.

## Tests

- Add a test only when it fails with the change reverted, hardcodes its expected values and runs at the layer that owns the behavior.
- Tests run the scripts as child processes with a scratch `HOME`, never against the real config or vault.

## Rules

- Pull request titles follow Conventional Commits (`feat:`, `fix:`, `chore:` ...).
- Every action is pinned to a full commit SHA with its version comment; each job gets the least `permissions` it needs.
- No em dashes or emojis in tracked text.
