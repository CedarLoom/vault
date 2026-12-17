---
name: brain-daily
description: Compile personal vault inbox captures into tracked prose notes via cvault, archive processed files, and write a daily summary.
---

# brain-daily

Compile `<vault>/inbox/` captures into tracked prose notes and write today's daily summary.

## Setup

1. Load **only** `<pluginRoot>/templates/filing.md` for folder, front matter, citation, and `cvault` command rules. Do not load `brain-ask` rules.
2. Read `$CVAULT_HOME/config.json` (default `~/.config/cvault/config.json`) for `<vault>` and confirm `mode` is `"personal"`.
3. Read `<vault>/rules.md` if present.

## Steps

1. List `<vault>/inbox/` (ignore dotfiles starting with `.`). If there are no inbox files, skip steps 2 to 5, run step 6, and finish with a brief "nothing to file" summary.
2. For each inbox file, read its contents and inspect existing notes (with `rg` or `search_files`) to decide whether to append to an existing note or create a new one.
3. Apply changes strictly through `cvault` following `templates/filing.md`:
   - Write each new note draft to `<vault>/inbox/.draft.md` and run `cvault note add <relpath> --from inbox/.draft.md --json`. Remove `inbox/.draft.md` with `rm` afterward.
   - Write append batches to `<vault>/inbox/.plan.json` and run `cvault note append --from inbox/.plan.json --json`. Remove `inbox/.plan.json` with `rm` afterward.
   - Do not use shell pipes, redirections, or `cvault note rewrite` (blocked in `personal` mode and under `cedarloom-guard`).
   - Never bypass a `cvault` refusal (exit `1`). Leave the refused inbox file in place and record the filename plus reason under `## Review` without repeating secret values.
4. Archive each successfully filed inbox file to `<vault>/archive/<YYYY-MM-DD>/<filename>` without overwriting. If that target already exists, append `-2`, `-3`, and so on before `.md`.
   - If `<vault>/archive/<YYYY-MM-DD>/` exists, run `mv -n inbox/<filename> archive/<YYYY-MM-DD>/<target>`.
   - Otherwise, write the exact contents to `archive/<YYYY-MM-DD>/<target>`, verify equality with `cmp -s`, and remove the inbox copy with `rm inbox/<filename>`.
5. Record today's run in `daily/<YYYY-MM-DD>.md`:
   - If the file does not exist, create it via `cvault note add` with front matter (`title`, `created`, `updated`, `confidence`) and `## Summary` / `## Review` sections.
   - If it exists, append concise bullet lines under `## Summary` (and `## Review` if needed) via `cvault note append`.
6. Run `cvault check --json`. If any findings are reported, append concise summary lines under `## Review` in `daily/<YYYY-MM-DD>.md` (masking any sensitive values) and include them in the run reply.
