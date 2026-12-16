# AGENTS.md

## Commands

- `pnpm install`: installs the workspace dependencies and test dev dependencies.
- `pnpm -r build`: builds the TypeScript packages in `packages/` to their `dist/`. The commands of the `cvault` CLI register in `packages/cli/src/index.ts`.
- `pnpm test`: runs the tests of the packages and scripts under Vitest. CI builds the packages, checks strict TypeScript configs, runs `pnpm test`, and tests the packed `@cedarloom/vault` tarball in `.github/workflows/checks.yml` on Node.js 26, on Linux for every pull request and push to main. No CI job runs on macOS.
- `pnpm vt <path> '<name>'`: runs the tests whose file path contains `<path>` and whose name contains `<name>`, and fails unless a test passed and none failed. Check a single test with it: `vitest run -t` exits 0 when no test matches.
- Before every push, after your last edit: run `pnpm -r build`, `node .github/scripts/strict-tsconfig.mjs`, then `pnpm test`, as CI does. Never use `--no-verify`.
- Don't poll CI: wait with `gh pr checks --watch --interval 30`.

- Repo rules names what is critical or elevated here beyond the generic risk classes.
- Tests follow the Tests section.
- Every change keeps the targets under Every change considers working. Before changing an area with a footgun doc, read that doc.

## Repo rules

- Only `packages/core` writes the vault: new code writes through it, and `packages/cli` calls its functions ([ADR-002](docs/adr/002-one-write-gateway.md)).
- Writes through the core are additive. Supersede and forget are the only in-place edits, each behind a `preview` and `--yes`.
- A batch in a vault of the shared profile, or of the team profile on a review branch, merges its branch's upstream under the vault lock (`packages/core/src/git.ts` pull) and pushes after its commit. A team batch never commits or pushes on the remote's default branch (`packages/core/src/git.ts` review): it writes nothing there. The merge brings in the collaborators' own commits, which may change or delete notes; it overwrites no uncommitted or ignored file and aborts on a conflict, before the batch writes.
- The archive moves of inbox files, by `cvault daily apply` and its Health step, run under the vault lock and never replace a file; a daily run's archive moves get one empty commit and its Health step's moves a second, each with a subject that names no file.
- Critical:
  - A change to where an existing vault write lands: which file, or where in it.
  - A change that adds or alters a move, a delete or an in-place edit in the vault, or weakens its preview or `--yes`. The vault holds the user's notes. A write that replaces its file through a temp file and a rename is that write, not a move or a delete.
  - A change to the forgettable-folder policy: forget and the symlinked-folder check.
  - A change to the write guard: parsing, validation, the lock, block ids, the source check and the batch commit to the vault's git repository.
  - A change to which rule the rules screen applies, to an inbox file or a write.
  - A change that loosens a path or line check.
  - A change that lets a session pointer, a log line or a note carry transcript or file content.
  - A change that adds or alters a vault write that Elevated does not name, such as one outside `packages/core`.
  - A change to the npm publish workflow or release configuration.
- Elevated, for a note outside `inbox/` and `archive/`, and only when the change's tests run it against a scratch `HOME` and vault (else critical): an additive write through `packages/core`, such as a note it creates when missing or lines it appends.
- Every action is pinned to a full commit SHA with its version comment; each job gets the least `permissions` it needs.
- No em dashes or emojis in tracked text.

## Tests

- Add a test only when it fails with the change reverted, hardcodes its expected values and runs at the layer that owns the behavior.
- Tests run against a scratch `HOME` and vault, never against the real config or vault.

## Every change considers

- Targets: Node.js 26 or later on Linux and macOS. Windows is untested.
- One config folder (`$CVAULT_HOME`, else `~/.config/cvault`) names one vault. No command reads two vaults.
- The vault holds the user's notes: code creates what is missing and never overwrites or deletes a line or file there, apart from the in-place edits of Repo rules.
- Clean slate: a change that replaces something removes the old form with every reference to it. No shims, fallbacks to old paths or formats, or commented-out code.
- The vault path check in `packages/core/src/vault.ts`: [macOS privacy block](docs/agents/macos-privacy.md).

## Pointers

- [README](README.md): CLI installation, commands and `schema.json`.
- Commit subjects and pull request titles: [Conventional Commits 1.0.0](https://www.conventionalcommits.org/en/v1.0.0/).
