# @cedarloom/vault

`cvault` is the core CLI and write gateway for Markdown vaults in git. Every write passes through one locked, additive gateway that reads record kinds, views and folder guards from `<vault>/schema.json`, screens lines against `rules.md`, assigns stable block ids, requires sources and records each batch as a git commit.

## Install

Requires Node.js 26 or later on macOS or Linux.

```sh
npm install --global @cedarloom/vault
cvault --version
```

## Usage

Initialize a vault with a product's `schema.json` (for example from CedarLoom/second-brain):

```sh
cvault init --vault ~/my-vault --schema /path/to/schema.json
```

Commands register in `packages/cli/src/index.ts`:

- `cvault init`, `cvault ensure`, `cvault starter`
- `cvault add achievement`, `cvault decision supersede`, `cvault forget`
- `cvault get`, `cvault search`, `cvault open`, `cvault check`
- `cvault rules screen`, `cvault rules audit`, `cvault inbox`
- `cvault daily apply`, `cvault daily duplicates`, `cvault daily transcripts`, `cvault daily msg`
- `cvault session start`, `cvault session end`, `cvault obsidian open`, `cvault obsidian prepare`

## Profiles

`cvault init --profile personal|shared|team` records who uses the vault in `$SECOND_BRAIN_HOME/config.json`; a missing key means `personal`.

- `personal` and `team`: each batch commits to the vault's local repository only.
- `shared`: under the vault lock, each batch fetches the upstream of the current branch and merges it, with no editor, after it commits the user's own edits and before it writes; after its commit it pushes the branch. A merge conflict aborts the merge, names the conflicting files and writes nothing; so does a merge that would overwrite an uncommitted or ignored file. A failed fetch or push goes to stderr: the batch's commits stay local and the next batch's push takes them along.

## Development

```sh
pnpm install
pnpm -r build
node .github/scripts/strict-tsconfig.mjs
pnpm test
```

## License

MIT
