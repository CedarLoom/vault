---
title: Git and profiles
sidebar_label: Git and profiles
description: "How cvault commits, keeps raw files out of git, and syncs shared and team vaults."
---

# Git and profiles

## Raw files and git

Raw material stays out of git: `cvault init`, `cvault ensure` and, outside a team vault, `cvault session start` add the lines `/inbox/`, `/archive/` and `/skipped.log` to the vault's `.gitignore` where it lacks them, creating it when missing, and commit it alone as `cvault: .gitignore`. Every line the file has stays. A new repository's first commit holds it. A team vault off its review branch, a repository that cannot commit now, and a `.gitignore` that is a link or cannot be read get no change and a message; the next run tries again, in a team vault `cvault ensure` on its review branch. A user's negation such as `!inbox/` stays in force. A file already in the vault's history stays there.

## Session edits

Edits outside a batch, such as an agent's tick or alias in a session or the user's own in Obsidian, are committed when a session ends: `cvault session end` writes the session's pointer and starts `cvault session commit` as a detached process, so the end returns at once, within the short budget a host gives its session-end hooks (1.5 seconds in Claude Code). `cvault session commit` commits each changed, new or removed note (`.md`) of the vault that git may hold, in one commit `cvault: session edits in <paths>`, under the vault lock, as a batch commits the user's edits before it writes, and prints each path it committed. It runs at every end, also the later ends of a host that ends a session on every turn. The screen reads each note's lines that the last commit does not hold: a note with a line that breaks a rule of `rules.md`, or holds a likely secret, or a contact detail in a vault that keeps no personal data, stays uncommitted, and stderr names the note and the rule. One run commits at most 200 notes and names the first 20 in the subject; the next run commits the rest. Left out, as no batch commits them: notes in `inbox/` and `archive/`, person notes in a vault that keeps no personal data, a note the user staged in part, and every file a `.gitignore` rule matches, which is how to keep a note out of these commits. Other files and the index's other entries stay as they are. No change, no repository, a merge or rebase in progress, a detached `HEAD`, a missing git identity or no valid `schema.json` makes no commit; a vault lock held for 10 seconds fails it. The detached commit's errors are not shown, and the next end tries again. A team vault commits them only on a review branch, by the remote's default branch as `refs/remotes/<remote>/HEAD` records it, with no call to the remote; on the default branch the edits stay uncommitted. Nothing is pushed: in a shared or team vault the next batch's push takes the commit along.

## Config and profiles

The config folder is `$CVAULT_HOME`, else `~/.config/cvault`. Its `config.json` names one vault; set `CVAULT_HOME` to another folder for a second vault. `cvault init --profile personal|shared|team` records who uses the vault there; a missing key means `personal`.

- `personal`: each batch commits to the vault's local repository only.
- `shared`: under the vault lock, each batch fetches the upstream of the current branch and merges it, with no editor, after it commits the user's own edits and before it writes; after its commit it pushes the branch. A merge conflict aborts the merge, names the conflicting files and writes nothing; so does a merge that would overwrite an uncommitted or ignored file. A failed fetch or push goes to stderr: the batch's commits stay local and the next batch's push takes them along.
- `team`: each batch commits on a review branch and syncs as in `shared`, merging and pushing the branch's own upstream and never the default branch. A branch without an upstream is pushed to the repository's only remote under its own name and gets it as its upstream. A batch on the remote's default branch (the `HEAD` of the repository the push goes to, or, when it cannot be reached, as `refs/remotes/<remote>/HEAD` records it, in any letter case), on a branch that pushes to it, with no default known or named, on a detached `HEAD`, during a merge or rebase, without a git identity, or with no single remote or push URL to push to writes nothing and says what to do, such as `git switch --no-track -c <name>`; the host's review then decides what reaches the default branch. A team vault without a repository writes uncommitted, as any profile does.
