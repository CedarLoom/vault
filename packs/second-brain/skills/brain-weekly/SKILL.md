---
name: brain-weekly
description: Run a read-only weekly health sweep of the personal vault for stale notes, orphans, broken links, duplicates, and contradictions.
---

# brain-weekly

Perform a **read-only** weekly sweep of the personal vault. Never edit, move, or delete any file.

## Steps

1. Read `$CVAULT_HOME/config.json` (default `~/.config/cvault/config.json`) to locate `<vault>` and confirm `mode` is `"personal"`.
2. Run `cvault check --json` and collect all reported findings (front matter errors, broken wikilinks, orphans, stale notes, rule matches, secret matches).
3. Inspect tracked notes across `topics/`, `hubs/`, `decisions/`, and `research/` (using `rg`, `find`, and `read_file`) for issues beyond automated checks:
   - **Stale notes and research to review**: notes whose front matter `updated` or `reviewed` date is old (for example, over 90 days) or active topics with no recent review. Never rely on filesystem modification times.
   - **Orphans and broken links**: list findings from `cvault check --json` and note which hub or topic could link them.
   - **Near-duplicate titles**: compare file names, `title`, and `aliases` for overlap that should be merged manually.
   - **Potential contradictions**: compare claims across active `topics/`, `decisions/`, and `research/` notes. Cite both file paths and headings or `^<id>` anchors when flagging a conflict.
4. Output a concise report grouped by category:
   - `Check findings`
   - `Stale notes and research`
   - `Orphans and broken links`
   - `Near-duplicate titles`
   - `Potential contradictions`
   - `Suggested manual actions`
