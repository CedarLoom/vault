---
title: Obsidian
sidebar_label: Obsidian
description: "Home.md, Brain.base, bookmarks.json, app.json, search, and git-only sync for Obsidian vaults."
---

# Obsidian

Open any initialized vault folder in Obsidian with **Open folder as vault**. Every file is plain Markdown plus a small set of core configuration files.

## `Home.md`

- **Second brain:** embeds `![[Brain.base]]` and includes two core Obsidian Search queries: open tasks (`task-todo`) across tracked folders and notes with `[status:contested]`.
- **Team wiki:** links `[[index]]`, `[[log]]`, and `[[rules]]` and includes core Obsidian Search queries for contested claims (`"[status:: contested]"`), decisions (`path:decisions`), and open questions (`"## Open questions"`).

## `Brain.base` (second brain)

`cedarloom-second-brain` ships one Obsidian Base (`Brain.base`) with three `table` views filtered to `.md` files and sorted by front matter dates (no `kanban` board and no `file.mtime`):

| View | Folder and filter | Columns | Sort |
| --- | --- | --- | --- |
| Active topics | `topics/`, `status == "active"` | `file.name`, `status`, `confidence`, `updated` | `updated` descending |
| Research | `research/` | `file.name`, `confidence`, `reviewed`, `updated` | `reviewed` descending |
| Decisions | `decisions/` | `file.name`, `status`, `confidence`, `updated` | `updated` descending |

## `.obsidian/bookmarks.json`

Pinned files copied on first `cvault init` (existing files are never overwritten):

- **Second brain:** `Home.md`, `Brain.base`, `rules.md`.
- **Team wiki:** `Home.md`, `index.md`, `log.md`, `rules.md`.

## `.obsidian/app.json`

- **Second brain:** sets `attachmentFolderPath` to `"assets"` and `userIgnoreFilters` to `["inbox/", "archive/"]`.
- **Team wiki:** sets `userIgnoreFilters` to `["inbox/"]` (no attachment folder inside `sources/`).

`cvault init` adds `/.obsidian/workspace*.json` to `.gitignore` so pane layout changes stay out of git history.

## Search

- **In Obsidian:** use built-in Obsidian Search and the embedded `query` blocks in `Home.md`.
- **In coding agents and Hermes:** use `rg` (or `git grep`) together with `Home.md` (personal vault) or `index.md` (team wiki).

## Sync

Git is the only sync tool; Obsidian Sync and third-party sync services are not used.
