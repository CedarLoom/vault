---
title: Get started
sidebar_label: Get started
description: "Install prerequisites, add the CedarLoom plugin packs for Claude Code, Codex, Antigravity, or Copilot CLI, and run setup."
---

# Get started

Install the prerequisites, add the plugin pack you need for your coding agent, and run its setup skill.

## Prerequisites

- **Node.js** 22 LTS or later (release CI uses Node.js 26).
- **git** with `user.name` and `user.email` configured.
- **Obsidian** to open the vault folder.
- **Hermes Agent** for scheduled local runs.
- **GitHub CLI (`gh`)** if you are setting up a team wiki (authenticated via `gh auth status`).

Install the `cvault` CLI globally:

```sh
npm install -g --ignore-scripts @cedarloom/vault@2
cvault --version
```

The setup skills also offer to install `cvault` or show the Hermes Agent install steps after asking for confirmation.

## Install plugin packs

The repository ships two packs (`cedarloom-second-brain` and `cedarloom-wiki`) in one marketplace named `cedarloom-knowledge`. Install either or both.

### Claude Code

```sh
claude plugin marketplace add CedarLoom/vault
claude plugin install cedarloom-second-brain@cedarloom-knowledge
claude plugin install cedarloom-wiki@cedarloom-knowledge
```

### Codex

```sh
codex plugin marketplace add CedarLoom/vault
codex plugin add cedarloom-second-brain@cedarloom-knowledge
codex plugin add cedarloom-wiki@cedarloom-knowledge
```

Codex skips symlinks when copying plugins, so every file under `packs/` is a real file. For `cedarloom-second-brain`, trust its `SessionStart` hook once in `/hooks`.

### Antigravity (`agy`)

Install each pack using its subfolder URL:

```sh
agy plugin install https://github.com/CedarLoom/vault/tree/main/packs/second-brain
agy plugin install https://github.com/CedarLoom/vault/tree/main/packs/wiki
```

Antigravity invokes skills as bare `/<name>`. Every skill folder name is unique across both packs.

### Copilot CLI

```sh
copilot plugin marketplace add CedarLoom/vault
copilot plugin install cedarloom-second-brain@cedarloom-knowledge
copilot plugin install cedarloom-wiki@cedarloom-knowledge
```

Live `copilot` CLI installation is not tested locally on this build environment.

## Run setup

Start a session in your coding agent and run one setup skill:

- Personal vault: `/brain-setup`
- Team wiki: `/wiki-setup`

Each setup skill asks one upfront prompt with defaults, initializes the vault with `cvault init`, configures the Hermes Agent profile with `hermes/configure.mjs`, installs and starts the single multiplexed Hermes gateway, registers the default cron jobs, and runs a strict verification script (`scripts/check.mjs`).

:::note Separate config folders
One `$CVAULT_HOME` folder names one vault. Keep the default `~/.config/cvault` for a personal vault and use a distinct folder (such as `~/.config/cvault-wiki`) for each team wiki.
:::

:::warning macOS privacy folders
Place vaults outside `~/Desktop` and `~/Documents` (for example `~/second-brain` or `~/team-wiki`). macOS privacy protection blocks scheduled background jobs from reading or writing inside those two folders.
:::

After setup finishes, open the vault folder in Obsidian and configure a model for the Hermes profile:

```sh
hermes -p second-brain model
```

Use `-p wiki` (or your chosen profile name) for a team wiki.
