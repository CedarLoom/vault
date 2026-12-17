---
slug: /
title: vault
sidebar_label: Home
description: "cvault, the core CLI and write gateway for Markdown vaults in git."
---

# vault

`cvault` is the core CLI and write gateway for Markdown vaults in git. Agent batches go through cvault; checks run where data leaves the user: at commit for personal, at push and review for shared and team. The gateway is locked and additive: it reads record kinds, views and folder guards from `<vault>/schema.json`, screens lines against `rules.md`, assigns stable block ids, requires sources and records each batch as a git commit. Edits outside it, in Obsidian, a shell or a session, meet the checks at those boundaries: `cvault session commit` and a batch's commit of the user's own edits screen a note's new lines before they commit them, and a team's CI can run `cvault check --ci` on its review pull request. A commit or push the user makes with git directly meets no check of cvault.

CedarLoom/second-brain (a personal and work vault) and CedarLoom/wiki (a shared or team wiki) each ship a `schema.json` and build on `cvault`.

## Install

Requires Node.js 26 or later on macOS or Linux.

```sh
npm install --global @cedarloom/vault
cvault --version
```

`cvault --help` lists the commands.

## Usage

Initialize a vault with a product's `schema.json`, such as the one of CedarLoom/second-brain or CedarLoom/wiki:

```sh
cvault init --vault ~/my-vault --schema /path/to/schema.json
```

Then see [Commands](commands.md), [schema.json](schema.md) and [Git and profiles](git-and-profiles.md).

## Development

```sh
pnpm install
pnpm build
node .github/scripts/strict-tsconfig.mjs
pnpm test
```

## License

MIT
