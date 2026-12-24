# AGENTS.md

## Commands

- `pnpm install`: the root and `cli/`. `site/` has its own lockfile: install and build it there.
- `pnpm manifests`: writes the marketplace catalogs, the pack manifests, the hook files and the copies of `hermes/` in both packs. Run it after a change to `hosts/` or `hermes/` and commit every file it writes. Never edit those files by hand.
- `pnpm shrinkwrap`: run it after changing a dependency in `cli/package.json` and commit `cli/npm-shrinkwrap.json`.
- `pnpm vt <path> '<name>'`: the matching Vitest tests. Run `pnpm build` first: tests run the built CLI.

## Before you push

Run these after your last edit. Never use `--no-verify`.

1. `pnpm manifests:check`
2. `pnpm build`
3. `node .github/scripts/strict-tsconfig.mjs`
4. `pnpm test`
5. `python3 -m unittest discover -s test/hermes -p 'test_*.py'`

## Code

- Git hooks on a user's vault stay enabled: never pass `-c core.hooksPath=/dev/null`.
- `yaml` stays the only runtime dependency of the CLI.
- The CLI runs on Node.js 22 and later, on Linux and macOS. Windows is untested.
- Read [macOS privacy](docs/agents/macos-privacy.md) before you write a vault path in a skill, a doc or an example.
- Each workflow job gets the least `permissions` it needs.

## Public content

- Never name a private organization or repository in tracked text, commits or pull requests.
- No AI attribution and no maintainer lines there either.
