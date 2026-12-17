---
name: wiki-setup
description: Set up a team Markdown wiki vault with cvault in team mode, GitHub Actions CI, Obsidian starters, and Hermes Agent scheduled jobs.
---

# wiki-setup

Set up a team wiki vault backed by `cvault` (`team` mode only), Obsidian, and Hermes Agent. `git` is the only sync tool.

Every vault change lands on a review branch, passes CI (`wiki-checks`), and merges via pull request.

## Upfront Prompt

Ask **once** before making changes and collect these four inputs (show defaults):

1. **Vault path** (default: `~/team-wiki`). Warn on macOS if the path is under `~/Desktop` or `~/Documents` because macOS privacy permissions can block background scheduled runs.
2. **GitHub repository**: existing repo URL to clone, or `owner/repo` to create as a new private repo.
3. **Config folder (`CVAULT_HOME`)**: distinct path from any personal vault config (default: `~/.config/cvault-wiki`).
4. **Schedule and Hermes profile**: profile name (default: `wiki`), daily check cron (default: `0 18 * * *`), daily ingest cron (default: `30 18 * * 1-5`), and weekly lint cron (default: `0 16 * * 5`).

Wait for the user's answers, then run the four steps straight through without optional menus.

Let `<pluginRoot>` be the installed `cedarloom-wiki` pack root (two directories above this skill's `skills/` folder).

## Step 1: Check Prerequisites

Verify each tool is available:

- `node -v` (require Node.js 22 or later)
- `cvault --version`
- `git --version` (also check `git config user.name` and `git config user.email`)
- `gh auth status`
- `hermes --version`

If `node`, `git`, or `gh` auth is missing, explain the gap and stop until fixed. If `cvault` or `hermes` is missing, ask the user to confirm before installing it:

```sh
npm install -g --ignore-scripts @cedarloom/vault@2
```

Install `hermes` using its official installer only after explicit user confirmation.

## Step 2: Initialize Vault, CI, and Review Branch

1. If `<vault>` does not exist yet:
   - Existing repo: `gh repo clone <repo-url> <vault>`
   - New private repo: `gh repo create <owner/repo> --private --clone <vault>`
2. Initialize the vault in `team` mode and copy missing starters (`AGENTS.md`, `index.md`, `log.md`, `Home.md`, `rules.md`, `.obsidian/app.json`, `.obsidian/bookmarks.json`):

```sh
CVAULT_HOME=<cvault-home> cvault init --vault <vault> --mode team --obsidian <pluginRoot>/starters
mkdir -p <vault>/inbox <vault>/.github/workflows
```

3. Copy the required CI workflow (if not already present):

```sh
cp -n <pluginRoot>/templates/wiki-checks.yml <vault>/.github/workflows/wiki-checks.yml
```

4. Switch into `<vault>`. If the repository has no commits yet, create an empty root commit on the default branch or switch straight to a review branch named after the user (`<user>`):

```sh
git switch -c <user>
```

   (If `<user>` already exists, run `git switch <user>`.) Never work on `main` or `master`.
5. If this is a brand-new repository with no default branch commit on `origin`, stage and commit `.gitignore`, `.github/workflows/wiki-checks.yml`, `AGENTS.md`, `Home.md`, `index.md`, `log.md`, `rules.md`, and `.obsidian/{app.json,bookmarks.json}` on the review branch, then push and open the initial pull request:

```sh
git add .gitignore .github/workflows/wiki-checks.yml AGENTS.md Home.md index.md log.md rules.md .obsidian/app.json .obsidian/bookmarks.json
git commit -m "chore(wiki): initialize team wiki starters and CI"
git push -u origin <user>
gh pr create --title "chore(wiki): initialize team wiki starters and CI" --body "Initial team wiki layout, starters, rules.md, and required wiki-checks workflow."
```

   (If the repository is empty on GitHub and `gh pr create` needs a base commit first, create an initial commit on `main` with `.gitignore` and push `main` before branching `<user>`.)
6. Remind the user to enable branch protection on the default branch on GitHub:
   - Require a pull request before merging.
   - Require the `wiki-checks` status check to pass.
7. Remind the user to verify `rules.md` and add any `Skip: <topic or phrase>` terms under `## Skip`.

## Step 3: Open in Obsidian

Tell the user to open `<vault>` in Obsidian via **Open folder as vault**. Confirm that `Home.md`, `index.md`, `log.md`, `rules.md`, and the `.obsidian/bookmarks.json` pins are ready.

## Step 4: Configure Hermes Agent

1. Run the bundled configurator (idempotent, zero npm dependencies):

```sh
node <pluginRoot>/hermes/configure.mjs \
  --profile <name> \
  --vault <vault> \
  --cvault-home <cvault-home> \
  --skills-dir <pluginRoot>/skills \
  --pack wiki
```

2. Select and authenticate a model for the profile if none is set yet:

```sh
hermes -p <name> model
```

3. Install and start the default multiplexed gateway. **Never** pass `-p` to `hermes gateway install`, `start`, `restart`, or `run` (Hermes refuses those with exit code 78):

```sh
hermes gateway install && hermes gateway start
```

4. Register all three cron jobs unconditionally with `--deliver local`:

```sh
hermes -p <name> cron create \
  --name wiki-check \
  --schedule "<check-cron>" \
  --script vault-check.sh \
  --no-agent \
  --deliver local

hermes -p <name> cron create \
  --name wiki-ingest \
  --schedule "<ingest-cron>" \
  --deliver local \
  --prompt "Run wiki-ingest on the team wiki vault: compile inbox/ onto the review branch and open or update the pull request."

hermes -p <name> cron create \
  --name wiki-lint \
  --schedule "<lint-cron>" \
  --deliver local \
  --prompt "Run wiki-lint on the team wiki vault: perform the weekly sweep onto the review branch and open or update the pull request."
```

5. Run the strict verification script:

```sh
CVAULT_HOME=<cvault-home> node <pluginRoot>/skills/wiki-setup/scripts/check.mjs --profile <name>
```

   Do not report setup complete while any check fails.
6. Tell the user to export `CVAULT_HOME=<cvault-home>` when running `cvault` manually in a shell against this wiki.
