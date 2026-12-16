# @cedarloom/vault

`cvault` is the core CLI and write gateway for Markdown vaults in git. Every write passes through one locked, additive gateway that reads record kinds, views and folder guards from `<vault>/schema.json`, screens lines against `rules.md`, assigns stable block ids, requires sources and records each batch as a git commit.

## Install

Requires Node.js 26 or later on macOS or Linux.

```sh
npm install --global @cedarloom/vault
cvault --version
```

## Usage

Initialize a vault with a product's `schema.json` (for example from CedarLoom/second-brain):

```sh
cvault init --vault ~/my-vault --schema /path/to/schema.json
```

Commands register in `packages/cli/src/index.ts`:

- `cvault init`, `cvault ensure`, `cvault starter`
- `cvault add achievement`, `cvault decision supersede`, `cvault forget`
- `cvault get`, `cvault search`, `cvault open`, `cvault check`
- `cvault rules screen`, `cvault rules audit`, `cvault inbox`
- `cvault daily apply`, `cvault daily duplicates`, `cvault daily transcripts`, `cvault daily msg`
- `cvault session start`, `cvault session end`, `cvault obsidian open`, `cvault obsidian prepare`

## schema.json

The vault's `schema.json` declares, as `packages/schema` (`VaultSchema`) checks it:

- `type` and `version`: the product and the schema version, 1.
- `kinds`: each record kind's block id prefix, heading and line form, or the meeting kind.
- `views`: the notes, line form and place of each view.
- `fields`: the inline fields read as a list also with one value.
- `folders`: per top-level folder, `refuse` (no write lands there), `forgettable` (the folder of person notes `cvault forget` deletes from) and `noSymlink`.
- `noPersonalData` (optional): the profiles in which the vault keeps no personal data about people. In such a vault, a write to the forgettable folder is refused, a forget excepted, and so is a line with a likely email address or phone number (one with a country code and at least 7 digits, an area code in brackets, a local number of at least 9 digits starting with 0, or 3-3-4 digits; a git remote's user is no email address, and a date, a time range, a version or a UUID is no phone number); a name in a role, such as `[owe:: <name>]` or an owner or sign-off, stays allowed. The refusal names the profile and points to the personal vault, and the batch writes nothing; the daily run leaves out a line with a contact detail and goes on, and a line the core builds itself, such as a Health line naming an inbox file, gets each contact detail masked as `?`. `cvault check` and the daily run's Health step report each existing person note and contact detail by its kind and line, in place of the person checks.

## Profiles

`cvault init --profile personal|shared|team` records who uses the vault in `$SECOND_BRAIN_HOME/config.json`; a missing key means `personal`.

- `personal`: each batch commits to the vault's local repository only.
- `shared`: under the vault lock, each batch fetches the upstream of the current branch and merges it, with no editor, after it commits the user's own edits and before it writes; after its commit it pushes the branch. A merge conflict aborts the merge, names the conflicting files and writes nothing; so does a merge that would overwrite an uncommitted or ignored file. A failed fetch or push goes to stderr: the batch's commits stay local and the next batch's push takes them along.
- `team`: each batch commits on a review branch and syncs as in `shared`, merging and pushing the branch's own upstream and never the default branch. A branch without an upstream is pushed to the repository's only remote under its own name and gets it as its upstream. A batch on the remote's default branch (the `HEAD` of the repository the push goes to, or, when it cannot be reached, as `refs/remotes/<remote>/HEAD` records it, in any letter case), on a branch that pushes to it, with no default known or named, on a detached `HEAD`, during a merge or rebase, without a git identity, or with no single remote or push URL to push to writes nothing and says what to do, such as `git switch --no-track -c <name>`; the host's review then decides what reaches the default branch. A team vault without a repository writes uncommitted, as any profile does. Decision lines take `[owner:: <name>]`, which `cvault decision supersede --owner <name>` writes on its new line, and `cvault check` reports each accepted decision without one as `<path> decision-owner line <n>`.
- `team`, in `cvault check`: it also reports each note of `projects/`, `orgs/` or `research/` whose last commit is 90 days old or more as `<path> note-stale <date>`, from one `git log`. A note with uncommitted changes is left out.

## Development

```sh
pnpm install
pnpm -r build
node .github/scripts/strict-tsconfig.mjs
pnpm test
```

## License

MIT
