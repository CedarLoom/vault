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

## Development

```sh
pnpm install
pnpm -r build
node .github/scripts/strict-tsconfig.mjs
pnpm test
```

## License

MIT
