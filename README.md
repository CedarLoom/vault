# @cedarloom/vault

[![Sponsor](https://img.shields.io/badge/Sponsor-eikelandin-db61a2?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/eikelandin)

`cvault` is the core CLI and write gateway for Markdown vaults in git. Agent batches go through cvault; checks run where data leaves the user: at commit for personal, at push and review for shared and team. The gateway is locked and additive: it reads record kinds, views and folder guards from `<vault>/schema.json`, screens lines against `rules.md`, assigns stable block ids, requires sources and records each batch as a git commit. Edits outside it, in Obsidian, a shell or a session, meet the checks at those boundaries: `cvault session commit` and a batch's commit of the user's own edits screen a note's new lines before they commit them, and a team's CI can run `cvault check --ci` on its review pull request. A commit or push the user makes with git directly meets no check of cvault.

Docs: [cedarloom.github.io/vault](https://cedarloom.github.io/vault/).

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

## Commands

Status tags: **Stable** is covered by the test suite and was run end to end on a fresh vault. **Experimental** is covered by the test suite but not yet run in real use; its row says what is untested, and its behaviour may still change.

Every command works on the vault the config folder names, apart from `cvault check --ci <path>`. A bad call prints the command's usage. Exit codes: 0 on success and 2 on a bad call or an error; 1 has one meaning per command, such as a write the core refuses or a search without hits. A missing or unknown command prints top-level usage and exits 1. `cvault daily apply` still exits 0 when the screen leaves out a line or new note, reporting each omission and any non-fatal warning to stderr.

| Command | What it does | Status |
| --- | --- | --- |
| `cvault init --vault <path> [--schema <file>] [--git] [--profile personal\|shared\|team]` | Writes the config, creates the vault, its `schema.json`, folders and root files, and starts a git repository with a first commit where none exists. Inside another git repository, `--git` creates the vault repository; without it (or without git or an identity), init creates none and later writes stay uncommitted | Stable |
| `cvault ensure [--schema <file>]` | Creates what is missing of the configured vault and prints its path | Stable |
| `cvault starter --dir <product> [add <id>]` | Lists a product's starters, or creates the missing notes of one in one commit | Stable |
| `cvault note add <path> --from <file\|-> [--json]` | Creates one new note of a kind of `schema.json`, giving each record a block id | Stable |
| `cvault note append --from <plan.json\|-> [--json]` | Adds record or view lines under `## ` headings of existing notes in one commit | Stable |
| `cvault note rewrite --from <plan.json\|-> [--yes] [--json]` | Rewrites or removes a `## ` section, or sets a front matter property, of existing notes in place, in a team vault on its review branch only (not yet run in real use) | Experimental |
| `cvault source add <file\|-> --to <folder>/[<sub>/]<name> [--json]` | Adds a text file as a new file in a `refuse` folder, such as `sources/`, in one commit | Stable |
| `cvault add achievement --note <path> ... [--json]` | Adds one achievement line to an existing note | Stable |
| `cvault decision supersede <id> ... [--yes]` | Previews, then with `--yes` marks a decision superseded and adds its successor | Stable |
| `cvault forget <people note> [--yes]` | Previews, then with `--yes` deletes a person note; the mentions stay for the user | Stable |
| `cvault get [--json] <id>` | Prints the line that holds a block id | Stable |
| `cvault search <query> [--kind <kind>]... [--state <state>]... [--since <date>] [--until <date>] [--limit <n>] [--notes] [--json]` | Searches line records, or with `--notes` note bodies, by a derived SQLite index | Stable |
| `cvault check [--json]` | Checks the vault by its `schema.json` and changes nothing | Stable |
| `cvault check --ci <path> [--json]` | Checks the vault at `<path>` for a review pull request's CI, with no config folder (not yet run in a hosted CI) | Experimental |
| `cvault inbox <project\|general> <file\|folder>...` or `cvault inbox <project\|general> --text` | Copies files, or saves standard input, into `inbox/` | Stable |
| `cvault rules screen` | Moves each inbox file a `Skip:` rule of `rules.md` names to `inbox/skipped/` and logs it | Stable |
| `cvault rules audit` | Prints notes that may break a rule and note lines that may hold a secret | Stable |
| `cvault daily apply <plan.json>` | Files a daily plan's lines, archives its inbox files, runs the Health step and writes the review | Stable |
| `cvault daily duplicates` | Prints inbox files whose content was filed before | Stable |
| `cvault daily transcripts` | Prints session pointers without a transcript path, with the transcript found | Stable |
| `cvault daily msg <file>` | Prints the strings of an Outlook `.msg` file in `inbox/` (tested on synthetic files only) | Experimental |
| `cvault session start --schema <file>` | Creates what is missing of the vault, its `schema.json` included, and prints a session's start context: the vault and the root files `schema.json` names | Stable |
| `cvault session end` | Leaves a pointer to the ended session in `inbox/`, copying nothing from the transcript, and starts `cvault session commit` detached | Stable |
| `cvault session commit` | Commits the vault's changed notes the screen passes as `cvault: session edits in <paths>` (not yet run from a real host's session end) | Experimental |
| `cvault obsidian prepare --dir <product>` | Copies a product's Obsidian presets into the vault where none is | Stable |

The rules screen reads `rules.md`: each `Skip: <term>` line is a rule named by the heading above it. It refuses a batch line, and `cvault rules screen` skips an inbox file, that holds the term as a whole word in any case and accent: `Skip: hr` holds in `met HR today` but not in `three`, and `Skip: jose` holds in `José`. A word is a run of letters: a digit, `_`, a symbol, a blank or a change from a lower-case to an upper-case letter ends it, so `Skip: payroll` holds in `Payroll_Q3.pdf`, `payroll2026` and `JohnPayroll`. In Chinese, Japanese, Korean, Thai, Lao, Khmer and Myanmar script a term matches anywhere, as words there have no blanks between them. A term of several words matches as a phrase across any run of blanks or line breaks, or a change of case, so `Skip: john smith` holds in `JohnSmith.pdf`, and a symbol at its start or end, as in `#payroll` or `sk-ant-`, needs no word boundary there. A plural or other form is another word: list each form on its own `Skip:` line.

The `shared` and `team` profiles are Stable: they ran end to end on two clones of one local remote, including merges of each other's commits, a merge conflict and the `team` refusal on the default branch. They have not yet run against a hosted remote such as GitHub, where `cvault` calls the same git fetch, merge and push. See [Config and profiles](#config-and-profiles).

## cvault obsidian prepare

`cvault obsidian prepare --dir <product>` copies every file under `<product>/obsidian/`, subfolders such as `.obsidian/` included (graph colour groups, app settings, Bases views, Canvas files), to the same path in the vault where none is. Dot entries other than the top `.obsidian/` folder are left out. It never overwrites a file, writes through a link or merges settings into a file. The files it created go into one commit, `cvault: obsidian presets in <paths>`; a team vault off its review branch refuses the run before any copy. A symbolic link in `obsidian/` or on the way in the vault, an unreadable file, or a file that would land in `inbox/`, `archive/` or a folder of `schema.json` (a starter seeds those) refuses the run before any copy.

## schema.json

The vault's `schema.json` declares, as `src/schema` (`VaultSchema`) checks it, everything the core knows of the vault. The core names no note kind or record kind of its own; only `cvault daily apply` files into the fixed folders of its daily run (`projects/`, `people/`, `daily/`, `research/`).

- `type` and `version`: the product and the schema version, 2. Any other version is refused.
- `folders`: the top-level folders `cvault init` and `cvault ensure` create, each with optional rules: `refuse` (no note write lands there; `cvault source add` only adds new files), `forgettable` (the folder of person notes `cvault forget` deletes from) and `noSymlink`.
- `files`: root files `cvault init` and `cvault ensure` create with the given text when missing. An existing file is never changed.
- `context`: the root files `cvault session start` prints, in order, after its `vault: <path> (config <file>).` line. A missing file is left out.
- `properties`: one type per front matter key, as [Obsidian properties](https://obsidian.md/help/properties) type them: `text`, `list`, `number`, `checkbox`, `date` or `datetime`. `cvault check` reports a value of another type as `front-matter-value`.
- `notes`: note kinds, each a regex over the vault-relative path; the first that matches is the note's kind. Per kind: `required` front matter keys (`front-matter-missing`), the `values` a key may take (`front-matter-value`), `staleDays` (`note-stale` once the note's last commit is that many days old; needs git) and `linked` (`note-orphan` when no other note links to it; a merged note's links do not count). `cvault note add <path> --from <file|->` creates one new note of a kind: its front matter needs a non-empty `source` and passes the kind's `required`, `values` and the property types, each record line keeps its kind and holds its `(source: ...)` without a block id (a meeting's outcome lines too), the screen reads it, and it is committed as `cvault: note <ids> in <path>` once the core gave each record a block id. It never replaces a note, also one whose name differs only in case, makes no folder whose name another case holds, and refuses a path through a symbolic link or into a `refuse` folder.
- `kinds`: the record kinds, each with its block id prefix, heading and line form (`checkbox`, `dated`, `optionally dated` or `fields`), or the meeting kind. Per kind, `fields` types each inline field `[field:: value]` as `text`, `date`, `list` (it may repeat) or a list of allowed values, and `required` names the fields a line needs; a nested list means one of them is enough. `cvault add achievement` and `cvault decision supersede` refuse a line that breaks its kind, and `cvault check` reports any line that does as `record`, such as one the daily run filed.
- `views`: the notes, line form and place of each view written without block ids: `{ "at": "end" }` as a section of the view's name at the note's end, `{ "under": [...] }` under a fixed heading path, or `{ "at": "heading", "title": "<regex>" }` under a `## ` heading each `cvault note append` write names, such as a wiki's `log.md` entry, added at the note's end when missing. The heading's text, without `## `, has the form `title`; each line has the view's line form.
- `noPersonalData` (optional, `true`): the vault keeps no personal data about people. A write to the forgettable folder is refused, a forget excepted, and so is a line with a likely email address or phone number (one with a country code and at least 7 digits, an area code in brackets, a local number of at least 9 digits starting with 0, or 3-3-4 digits; a git remote's user is no email address, and a date, a time range, a version or a UUID is no phone number); a name in a role, such as `[owe:: <name>]` or an owner or sign-off, stays allowed. The refusal points to the personal vault, and the batch writes nothing; the daily run leaves out a line with a contact detail and goes on, and a line the core builds itself, such as a Health line naming an inbox file, gets each contact detail masked as `?`. `cvault check` and the daily run's Health step report each existing person note and contact detail by its kind and line, in place of the person checks.

## cvault note append

`cvault note append --from <plan.json|-> [--json]` adds lines under `## ` headings of existing notes in one batch and one commit, `cvault: lines <ids> in <notes>`. The plan is JSON, such as this one for a wiki vault whose `topics/cache.md` exists:

```json
{ "writes": [{ "note": "topics/cache.md", "heading": "Key claims", "lines": ["- [claim:: Reads hit the cache first] [status:: accepted] (source: design review 2026-12-17)"] }] }
```

- A note of a note kind of `schema.json` takes record lines: `heading` is a record kind's heading, and each line is one record of a kind under it, with its `(source: ...)` and without a block id. The core gives each a block id. The note must exist (`cvault note add` creates one).
- A note of a view placed `{ "at": "heading", "title": ... }`, such as a wiki's `index.md` or `log.md`, takes view lines under `## <heading>`. The heading has the form `title`, each line the view's line form, and neither a block id; the heading is no record kind's heading, and a line is no heading. The note must exist (a starter seeds it).
- A plan holds at most 1000 lines; split a larger one. The screen reads every new line and heading. A line the section holds is skipped, also a view row with trailing blanks or a block id after it, so a rerun adds nothing. A note whose first line ends in CRLF gets CRLF on each line added. A refusal writes nothing: exit 1 for a plan the core refuses by its shape, a rule or a conflict, 2 for a bad call or another error.

## cvault note rewrite

`cvault note rewrite --from <plan.json|-> [--yes] [--json]` rewrites existing notes in place, only in a team vault on its review branch, where the pull request review guards the edit; a personal or shared vault stays additive. It edits notes of a note kind or a view of `schema.json` that git commits, never `rules.md`, an ignored note or a raw file of `inbox/` or `archive/`. The plan is JSON, such as this one for a wiki page:

```json
{ "writes": [
  { "note": "topics/cache.md", "heading": "TL;DR", "lines": ["Reads hit the cache first."] },
  { "note": "topics/cache.md", "property": "updated", "value": "2026-12-17" }
] }
```

- `{ "note", "heading", "lines" }` replaces the lines of the note's one `## <heading>` section, from the heading to the next heading of level 1 or 2, its `###` sections included, by `lines`, whose first and last line are not blank. The section's blank lines at its start and end, the heading and every other byte of the note stay. It refuses a record kind's heading, a section or a line with a block id, and lines that hold a heading of level 1 or 2, a setext underline or a code fence that never closes, which would end the section.
- `{ "note", "heading", "remove": true, "keptIn" }` removes the note's one `## <heading>` section, the heading and every line to the next heading of level 1 or 2, such as a month of a wiki's `log.md` compacted into a log archive. The note `keptIn` must hold `## <heading>` sections with each of the section's non-blank lines, in order and as often; a remove that already ran changes nothing; it refuses a `keptIn` that lacks one, names the note itself or is a note the plan edits, a record kind's heading and a section with a block id. The batch commits `keptIn` with the note, the user's own state of it first, so the removed lines are in the history it pushes.
- `{ "note", "property", "value" }` sets a front matter property the note holds as a plain `key:` line to a string, number, boolean, null or a list of them, as YAML writes it. Its type in `schema.json` and the values of the note's kind must take the value; every other line of the front matter stays.
- Without `--yes` it prints each change, `<note> ## <heading>` or `<note> <property>`, with `, kept in <note>` for a removed section, then each line before as `- <line>` and after as `+ <line>`, and writes nothing. With `--yes` it computes the changes again under the vault lock from the notes as they are; a note that changed since the run first read it, such as by the merge of the review branch's upstream, is a conflict. It writes them in one commit, `cvault: rewrite <notes>`, and pushes the review branch. The writes of one note apply in order; a plan the notes already hold prints `no change: the notes hold every write`.
- The screen reads each new line, heading and value. A plan holds at most 1000 lines. A refusal writes nothing: exit 1 for a plan the core refuses by its shape, its notes, a rule or a conflict, 2 for another profile, the default branch, a vault without a repository, a note git does not commit, a bad call or another error.

## cvault source add

`cvault source add <file|-> --to <folder>/<name>` or `--to <folder>/<sub>/<name>` adds the text of `<file>`, `-` for standard input, as a new file in a folder `schema.json` marks `refuse`, such as a wiki's `sources/`, so a page's citation travels with it in git. The file read stays as it is. The text must be UTF-8 without a NUL byte; the screen reads the path and every line. It never replaces a file, also one whose name differs only in case or Unicode form, refuses a path deeper than one folder below the refused folder, a hidden part and a symbolic link on the way, and makes the one folder below when missing. The file is committed as `cvault: source <path>` and, in a shared vault or on a team review branch, pushed as any batch. It prints `added <path>`, with `--json` `{"source": <path>}`, the path with its folders as the vault names them. A vault that keeps no personal data takes no source in its folder of person notes. Exit 1 for a file that exists, a folder of its path that exists in another case or a rule the screen finds, 2 for a bad call, text that is not UTF-8, a path it refuses or another error; a refusal writes nothing.

## cvault search

`cvault search <query>` finds the line records whose text holds every word of the query, best match first, by a derived SQLite index in the config folder that it syncs first; `--kind`, `--state`, `--since` and `--until` narrow the hits. `cvault search <query> --notes [--limit <n>] [--json]` searches the body of each note, without front matter, outside `inbox/` and `archive/`, and prints each hit's path and a snippet, best match first by BM25 ([SQLite FTS5](https://www.sqlite.org/fts5.html)). Both fold case and diacritics.

## cvault check

`cvault check [--json]` checks the configured vault by its `schema.json` and changes nothing. It prints each finding as `<path> <check> <detail>`, then a summary, then `Uncommitted: <n> (<paths>)` when the vault's git tree has uncommitted changes, then `held back: <note> (<rule>)` for each note the session commit holds back for a rule (see Session edits), or `held back: not checked: <reason>`. `--json` prints `{findings, unreadable, notChecked, uncommitted, heldBack}`, where `heldBack` is `{ok: true, notes: [{note, rule}]}` or `{ok: false, reason}`. Exit 1 with a finding or a held-back note, 0 without, 2 on a bad call or an error.

`cvault check --ci <path> [--json]` checks the vault at `<path>`, such as a repository's checkout in CI, and reads no config folder; it is the one check that takes a vault by its path. It runs the check by the vault's `schema.json` and the rules audit over every file of `<path>` but those of `.git`, and splits their findings. A failure prints as `<path> <check> <detail>`: `front-matter-broken`, `front-matter-missing`, `front-matter-value`, `record`, `link-broken` (also a page that cites a file of `sources/` left out of the commit), `conflict-copy`, `person-note`, `contact-detail`, `rule` (a file whose name or text holds a `Skip:` term of `rules.md`, with the rule's heading), `secret` (a line or the path of a file that may hold a secret, with the line number or `name`, and the kind) and `unreadable` (an entry not read, or a symbolic link, with the reason). Every other finding, such as `note-stale` or `note-orphan`, prints as `warning: <path> <check> <detail>`. Then `Not checked: <reasons>` when a check left something out, and the counts. `--json` prints `{failures, warnings, notChecked}`, each finding as `{check, path, detail}`. A likely secret, and in a vault that keeps no personal data a contact detail, prints as `?` in every finding, as CI logs outlive the pull request, and a line a GitHub runner would read as a workflow command, one that starts with `::` or holds `##[`, prints with `./` before it or `##?`, and `--json` writes `##[` as `##\u005b`. Exit 1 with a failure, 0 with warnings only, 2 on a bad call or an error, such as a vault without `rules.md`. A team vault's review pull request can run it as a CI step, with Node.js 26 or later. Check out the full history, such as `fetch-depth: 0` of `actions/checkout`, as `note-stale` reads commit dates. Restore `schema.json` and `rules.md` from the pull request's base commit, `$BASE_SHA`, such as `github.event.pull_request.base.sha` on GitHub, so the pull request cannot loosen the checks it runs under. Pin the version, so a release changes no gate unseen:

```sh
git checkout "$BASE_SHA" -- schema.json rules.md
npm install --global @cedarloom/vault@1.1.0
cvault check --ci .
```

`link-broken` names each wikilink or embed target outside fenced and inline code and comments (also over several lines), text values of front matter included, that no file of the vault resolves as Obsidian does: by its path from the vault's top or from the note's folder, else by its file name or the end of its path, with `.md` implied and case ignored ([Obsidian internal links](https://obsidian.md/help/links)). `link-broken` skips a target holding a template variable, such as `{{date}}` ([Templates](https://obsidian.md/help/plugins/templates)), that no file resolves.

## Raw files and git

Raw material stays out of git: `cvault init`, `cvault ensure` and, outside a team vault, `cvault session start` add the lines `/inbox/`, `/archive/` and `/skipped.log` to the vault's `.gitignore` where it lacks them, creating it when missing, and commit it alone as `cvault: .gitignore`. Every line the file has stays. A new repository's first commit holds it. A team vault off its review branch, a repository that cannot commit now, and a `.gitignore` that is a link or cannot be read get no change and a message; the next run tries again, in a team vault `cvault ensure` on its review branch. A user's negation such as `!inbox/` stays in force. A file already in the vault's history stays there.

## Session edits

Edits outside a batch, such as an agent's tick or alias in a session or the user's own in Obsidian, are committed when a session ends: `cvault session end` writes the session's pointer and starts `cvault session commit` as a detached process, so the end returns at once, within the short budget a host gives its session-end hooks (1.5 seconds in Claude Code). `cvault session commit` commits each changed, new or removed note (`.md`) of the vault that git may hold, in one commit `cvault: session edits in <paths>`, under the vault lock, as a batch commits the user's edits before it writes, and prints each path it committed. It runs at every end the `sessions` key lets in, also the later ends of a host that ends a session on every turn, and commits only in the vault that end wrote its pointer to. The screen reads each note's lines that the last commit does not hold: a note with a line that breaks a rule of `rules.md`, or holds a likely secret, or a contact detail in a vault that keeps no personal data, stays uncommitted, and stderr names the note and the rule. As that stderr goes nowhere when the end starts the commit detached, the daily Health block (the first 20), `cvault check` (which then exits 1) and the context of `cvault session start` (the first 20) name each note held back now, with its rule, never the line; with the config's `sessions` key off, no session end commits, and they name none. `rules.md` and `goals.md`, which name the rules, are screened for secrets and contact details only. The commit holds the bytes the screen read: an edit saved after that stays in the note for the next run. One run commits at most 200 notes and names the first 20 in the subject; the next run commits the rest. Left out, as no batch commits them: notes in `inbox/` and `archive/`, notes in a dot folder such as Obsidian's `.trash/`, person notes in a vault that keeps no personal data, a note that is a symbolic link or lies behind one, a note the user staged in part, a note where git holds a file above it or files below it, and every file a `.gitignore` rule matches, which is how to keep a note out of these commits. Other files and the index's other entries stay as they are. No change, no repository, a merge or rebase in progress, a detached `HEAD`, a missing git identity or no valid `schema.json` makes no commit; a vault lock held for 10 seconds fails it. The detached commit's errors are not shown, and the next end tries again. A team vault commits them only on a review branch, by the remote's default branch as `refs/remotes/<remote>/HEAD` records it, with no call to the remote; on the default branch the edits stay uncommitted, and so do they without that record, or when the remote pushes to another URL than it fetches from. `git remote set-head <remote> --auto` records it; a batch that reaches the remote works without it, so a batch that commits does not show the record is there. Nothing is pushed: in a shared or team vault the next batch's push takes the commit along.

Before a batch writes a note, it commits the user's own edits to it as `<client>: the user's edits to <paths>, before <op>`, so a revert of the batch takes back only its own lines. The screen reads the user's edits first, each note's lines the last commit does not hold, as it reads session edits: a note whose edits break a rule refuses the batch, which writes nothing and exits 1, naming the note and the rule, never the line; the note stays as the user left it, uncommitted. A rule of `rules.md` is the user's to waive by committing the note themselves; a likely secret or contact detail must leave the note. A preview refuses the same way, such as a supersede without `--yes`, and so does `cvault daily apply` for the day's daily note before it moves any inbox file. A forget makes no such commit. An edit saved in the moment between the screen and the commit goes in unscreened.

Before a batch writes a note, it commits the user's own edits to it as `<client>: the user's edits to <paths>, before <op>`, so a revert of the batch takes back only its own lines. The screen reads the user's edits first, each note's lines the last commit does not hold, as it reads session edits: a note whose edits break a rule refuses the batch, which writes nothing and exits 1, naming the note and the rule, never the line; the note stays as the user left it, uncommitted. A rule of `rules.md` is the user's to waive by committing the note themselves; a likely secret or contact detail must leave the note. A preview refuses the same way, such as a supersede without `--yes`, and so does `cvault daily apply` for the day's daily note before it moves any inbox file. A forget makes no such commit. An edit saved in the moment between the screen and the commit goes in unscreened.

## Config and profiles

The config folder is `$CVAULT_HOME`, else `~/.config/cvault`. Its `config.json` names one vault; set `CVAULT_HOME` to another folder for a second vault. `cvault init --profile personal|shared|team` records who uses the vault there; a missing key means `personal`.

- `personal`: each batch commits to the vault's local repository only.
- `shared`: under the vault lock, each batch fetches the upstream of the current branch and merges it, with no editor, after it commits the user's own edits and before it writes; after its commit it pushes the branch. A merge conflict aborts the merge, names the conflicting files and writes nothing; so does a merge that would overwrite an uncommitted or ignored file. A failed fetch or push goes to stderr: the batch's commits stay local and the next batch's push takes them along.
- `team`: each batch commits on a review branch and syncs as in `shared`, merging and pushing the branch's own upstream and never the default branch. A branch without an upstream is pushed to the repository's only remote under its own name and gets it as its upstream. A batch on the remote's default branch (the `HEAD` of the repository the push goes to, or, when it cannot be reached, as `refs/remotes/<remote>/HEAD` records it, in any letter case), on a branch that pushes to it, with no default known or named, on a detached `HEAD`, during a merge or rebase, without a git identity, or with no single remote or push URL to push to writes nothing and says what to do, such as `git switch --no-track -c <name>`; the host's review then decides what reaches the default branch. A team vault without a repository writes uncommitted, as any profile does.

## Development

```sh
pnpm install
pnpm build
node .github/scripts/strict-tsconfig.mjs
pnpm test
```

## License

MIT
