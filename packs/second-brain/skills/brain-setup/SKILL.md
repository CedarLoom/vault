---
name: brain-setup
description: Set up a personal second-brain vault with cvault, Obsidian views, git, and Hermes Agent scheduled jobs.
---

# brain-setup

Set up a personal Markdown vault backed by `cvault`, Obsidian, git, and Hermes Agent on Linux or macOS.

Resolve `<pluginRoot>` as two directories above this skill file (`<pluginRoot>/skills/brain-setup/SKILL.md`).

## Step 1: Collect settings (one prompt)

Ask the user once for all four settings, listing the defaults clearly. Accept blanks as defaults:

1. **Vault path** (default: `~/second-brain`)
2. **Git remote URL** (default: blank to skip)
3. **Workday start and end** in 24-hour local time (default: `08:30-17:30`)
4. **Workdays** (default: `Mon-Fri`)

Use `CVAULT_HOME` from the environment if set, otherwise `~/.config/cvault`. Use Hermes profile name `second-brain`.

On macOS, warn if the chosen vault path is inside `~/Desktop` or `~/Documents` because macOS privacy prompts can block scheduled jobs from reading those folders.

## Step 2: Check prerequisites

Check whether `git`, `node` (>= 22), `cvault`, and `hermes` are available on `PATH`.

- If `cvault` is missing, show `npm install -g @cedarloom/vault` and wait for the user's explicit yes before installing.
- If `hermes` is missing, show the official install instructions from `https://github.com/NousResearch/hermes-agent` and wait for the user's explicit yes before installing.
- Never install software without confirmation. Stop if a required tool remains missing.

## Step 3: Initialize the vault

Execute straight through once settings and prerequisites are ready:

1. Initialize the personal vault and copy missing Obsidian views:
   ```sh
   cvault init --vault "<vault>" --mode personal --obsidian "<pluginRoot>/obsidian"
   ```
2. Verify git identity (`git -C "<vault>" config user.name` and `user.email`). If either is unset, ask for name and email and set them in the vault repo.
3. If `<vault>/rules.md` does not exist, create it (never overwrite an existing file):
   ```markdown
   # Rules

   List sensitive terms or topics to keep out of tracked notes.
   Put one `Skip:` line per term under any heading.

   ## Example

   Skip: example-confidential-term
   ```

## Step 4: Configure Hermes Agent

Read `<pluginRoot>/hermes/hermes.md` if you need the full profile and guard contract.

1. Run the bundled configurator:
   ```sh
   node "<pluginRoot>/hermes/configure.mjs" \
     --profile second-brain \
     --vault "<vault>" \
     --cvault-home "${CVAULT_HOME:-$HOME/.config/cvault}" \
     --skills-dir "<pluginRoot>/skills" \
     --pack second-brain
   ```
2. Install and start the shared host-wide multiplexed gateway from the default profile. **Never** pass `-p` to `hermes gateway install`, `start`, `restart`, or `run` (Hermes refuses with exit 78):
   ```sh
   hermes gateway install && hermes gateway start
   ```
3. Check `hermes -p second-brain cron list` so re-running setup does not register duplicate jobs. Register all four cron jobs unconditionally with `--deliver local`, converting the user's workday start/end and workdays to standard 5-field cron expressions (defaults shown for `08:30-17:30`, `Mon-Fri`):
   - `brain-check` (daily, 30 minutes after workday end; default `0 18 * * *`, deterministic, zero tokens):
     ```sh
     hermes -p second-brain cron create --name brain-check --schedule "0 18 * * *" --script vault-check.sh --no-agent --deliver local
     ```
   - `brain-daily` (workdays at workday end; default `30 17 * * 1-5`):
     ```sh
     hermes -p second-brain cron create --name brain-daily --schedule "30 17 * * 1-5" --prompt "Run the brain-daily skill to file inbox notes." --deliver local
     ```
   - `brain-morning` (workdays at workday start; default `30 8 * * 1-5`):
     ```sh
     hermes -p second-brain cron create --name brain-morning --schedule "30 8 * * 1-5" --prompt "Run the brain-ask skill to produce a morning brief." --deliver local
     ```
   - `brain-weekly` (last workday, 30 minutes after workday end; default `0 18 * * 5`):
     ```sh
     hermes -p second-brain cron create --name brain-weekly --schedule "0 18 * * 5" --prompt "Run the brain-weekly skill for a read-only vault sweep." --deliver local
     ```

## Step 5: Configure git remote (when provided)

If the user provided a git remote URL:

1. Check `git -C "<vault>" remote get-url origin`. If missing, run `git -C "<vault>" remote add origin "<url>"`. If it points elsewhere, ask before changing it.
2. Stage and commit the starter tracked files (`git add` on `.gitignore`, `Home.md`, `Brain.base`, `rules.md`, `.obsidian/app.json`, `.obsidian/bookmarks.json`, then `git commit -m "init vault"`). Never pass `--no-verify`.
3. Push to `origin` with upstream tracking (`git -C "<vault>" push -u origin HEAD`).

## Step 6: Verify and hand off

Run the strict setup checker:

```sh
node "<pluginRoot>/skills/brain-setup/scripts/check.mjs"
```

Report every passing, skipped, and failing check. If any check fails, explain the cause and how to fix it.

Remind the user to:
1. Open `<vault>` as a folder in Obsidian.
2. Run `hermes -p second-brain model` if no model provider is configured yet.
