# Filing Contract

Reference for compiling inbox notes into a personal vault. Load this file during daily filing only.

## Folders

All tracked note folders are flat. Pick the single folder that best fits the note:

| Folder | Use for | Naming |
| --- | --- | --- |
| `topics/` | Ongoing projects, systems, concepts, and areas of work. | `<slug>.md` |
| `hubs/` | Index or map notes linking related topics and decisions. | `<slug>.md` |
| `decisions/` | Standalone decision records (context, choice, consequences). | `<YYYY-MM-DD>-<slug>.md` |
| `research/` | Investigations, comparisons, and synthesized reading notes. | `<YYYY-MM-DD>-<slug>.md` or `<slug>.md` |
| `daily/` | One daily summary note per filing day. | `<YYYY-MM-DD>.md` |

Gitignored folders (never written via `cvault`):
- `inbox/`: raw captures waiting to be filed.
- `archive/`: processed inbox files kept by date (`archive/<YYYY-MM-DD>/`).

Use lowercase ASCII kebab-case slugs (for example, `api-rate-limits.md`). Prefer updating an existing note over creating a duplicate.

## Front Matter

Front matter is optional flat YAML validated by `cvault` in `personal` mode. Unknown fields fail with exit `1`.

Allowed fields:

| Field | Type | Allowed values / format |
| --- | --- | --- |
| `title` | string | Short human-readable title |
| `status` | string | `active`, `paused`, `done`, `accepted`, `superseded`, `contested` |
| `created` | date | `YYYY-MM-DD` |
| `updated` | date | `YYYY-MM-DD` |
| `reviewed` | date | `YYYY-MM-DD` |
| `confidence` | string | `high`, `medium`, `low` |
| `tags` | list of strings | Flat lowercase tags |
| `aliases` | list of strings | Alternative wikilink names |
| `source` | string | Primary source URL, path, or citation |
| `repos` | list of strings | Related repository names (for example `org/repo`) |
| `refs` | list of strings | Related issue, PR, or ticket references |

Do not invent extra fields such as `date`, `type`, or `category`.

## Prose and Citations

- Write concise, clear prose. Keep each note focused on one subject.
- Include `confidence` in front matter (`high`, `medium`, or `low`) based on source strength.
- Include a `## Sources` section listing where facts came from (URLs, document titles, or archive paths).
- Under `## Contacts`, record **plain names only** (optionally a short role). Never record email addresses, phone numbers, or personal contact details.
- Link related notes with standard wikilinks (`[[note-slug]]`).
- Record new decisions as standalone notes in `decisions/`. Do not rewrite older decisions in place; link to the prior note and note the change in the new decision.
- In `personal` mode, `cvault note rewrite` is refused (exit `1`). Updates to existing notes are append-only.

## Sourced Log Lines

When appending factual updates under a heading (such as `## Log` or `## Notes`), write bullet lines carrying `(source: ...)`:

```markdown
- 2026-12-17: Switched queue retries to exponential backoff. (source: archive/2026-12-17/queue-notes.md)
```

`cvault` automatically stamps a short 7-character hex block ID (`^<id>`) onto newly added bullet lines (`- `, `* `, `+ `) that contain `(source: ...)` and do not already end with a `^<id>`. Do not fabricate random IDs manually.

## Screening

Every write is screened against `<vault>/rules.md` (`Skip:` rules) and built-in secret patterns (keys, tokens, passwords in URLs, JWTs, bearer tokens), and again by `.git/hooks/pre-commit`. Never copy secrets into notes or review reports.

## `cvault` Commands

Under Hermes with `cedarloom-guard`, shell pipes and redirections are blocked. Write draft notes and plan JSON files inside `inbox/` (for example `inbox/.draft.md`, `inbox/.plan.json`), pass them via `--from`, and remove the temporary file after `cvault` exits.

### `cvault note add`

Creates a new note and commits it through git hooks. Exits `3` if the file already exists.

```sh
cvault note add topics/api-rate-limits.md --from inbox/.draft.md --json
```

Success JSON output:

```json
{ "path": "topics/api-rate-limits.md" }
```

### `cvault note append`

Appends lines under target headings in existing notes and commits in one batch. Creates a missing heading at the end of the file. Deduplicates exact normalized lines (ignoring trailing `^<id>`). Exits `1` if a heading appears more than once.

```sh
cvault note append --from inbox/.plan.json --json
```

Input JSON (`plan.json`):

```json
{
  "edits": [
    {
      "path": "topics/api-rate-limits.md",
      "heading": "## Log",
      "lines": [
        "- 2026-12-17: Raised burst limit to 120 req/min. (source: archive/2026-12-17/rate-limits.md)"
      ]
    }
  ]
}
```

Success JSON output:

```json
{ "updated": [{ "path": "topics/api-rate-limits.md", "added": 1 }] }
```

### Exit Codes

- `0`: success.
- `1`: rule refusal, secret match, invalid front matter, or check finding.
- `2`: usage, config, I/O, symlink, lock, or git error.
- `3`: destination file already exists (`note add`).
