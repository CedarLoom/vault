# Team Wiki Filing Contract

This vault runs `cvault` in `team` mode. Every change lands on a review branch, passes CI (`wiki-checks`), and merges through a pull request. `git` is the only sync tool.

## Folders

| Folder | Tracked | Write command | Purpose |
| --- | --- | --- | --- |
| `topics/` | Yes | `cvault note add`, `note append`, `note rewrite` | Concept, system, product, and process pages. |
| `hubs/` | Yes | `cvault note add`, `note append`, `note rewrite` | Navigation pages grouping related topics. |
| `decisions/` | Yes | `cvault note add`, `note append`, `note rewrite` | Standalone decision records and rationale. |
| `research/` | Yes | `cvault note add`, `note append`, `note rewrite` | Investigations, benchmarks, and open inquiries. |
| `views/` | Yes | `cvault note add`, `note append`, `note rewrite` | Generated summaries and `log.md` archives (`views/log-archive-<YYYY-MM-DD>.md`). |
| `sources/` | Yes | `cvault source add` only | Add-only curated inputs. UTF-8 `.md` files of 262,144 bytes (256 KB) or less only. |
| `inbox/` | No (gitignored) | `write_file` / manual drop | Staging area for unprocessed inputs and temporary `cvault` plan files. |

Root view files (`Home.md`, `index.md`, `log.md`) are tracked and editable via `cvault note append` and `cvault note rewrite`. There is no `people/` folder and no federation of `index.md`.

## Source Policy

- `sources/` accepts UTF-8 Markdown (`.md`) files under 256 KB (262,144 bytes) with no NUL bytes and no symlinks.
- Reject binary files (PDF, images, archives, office documents) and oversized files in `cvault source add`, pre-commit, and CI. Cite their external URL or document ID inside the compiled note instead.
- Never copy external binaries into the repository.

## Front Matter

Use flat YAML only. Unknown keys fail `cvault` validation.

| Field | Type | Allowed values |
| --- | --- | --- |
| `title` | string | Optional display title. |
| `category` | string | Optional category matching `index.md`. |
| `status` | string | `active`, `draft`, `contested`, `archived`. |
| `created` | date | `YYYY-MM-DD`. |
| `updated` | date | `YYYY-MM-DD`. |
| `confidence` | string | `high`, `medium`, `low`. |
| `tags` | list of strings | Optional short labels. |
| `aliases` | list of strings | Optional alternative link titles. |

Do not invent counters or legacy fields such as `sources`, `open_questions`, or `date`.

## Citations and Inline Fields

- Every sourced bullet or claim uses the single inline citation form `(source: [[sources/<file>]])` or `(source: <url-or-doc-id>)`.
- `cvault note add` and `cvault note append` append a short `^<id>` block anchor to newly filed bullets carrying `(source: ...)`.
- Mark contested claims with `[status:: contested]` and record details under `## Open questions`.
- Attribute ownership with `[owner:: <name>]` or plain names under `## Contacts`.

## Privacy and Screening (`noPersonalData: true`)

- Never commit secrets, tokens, private keys, or URLs with embedded passwords.
- Never commit personal contact data (email addresses or phone numbers) in any tracked or unignored file.
- `rules.md` is mandatory in `team` mode (`cvault` fails closed if it is missing). Add one `Skip: <topic or phrase>` line per forbidden term under `## Skip`.
- `Skip:` rules apply to vault notes (the writable folders, `sources/`, and root views). Secret and contact checks apply to all tracked and unignored files.
- CI reads `rules.md` from the pull request base commit so a branch cannot weaken its own rules.

## Page Layout

Keep topic and decision pages prose-first and scannable:

1. YAML front matter.
2. `# Title`.
3. `## TL;DR` (2 to 4 crisp sentences summarizing the current consensus).
4. Body sections organized by topic, with cited bullets where claims come from a source.
5. `## Open questions` (when unresolved questions or contradictions exist).
6. `## Contacts` (plain names only, when relevant).
7. `## Sources` (bullet list of referenced `[[sources/...]]` links or external URLs/IDs).
