---
name: track-record
description: "Keeps a record of the user's wins at work as Markdown files in a local folder, ~/track-record/ unless TRACK_RECORD_HOME names another. Use for /track-record and its modes, when the user wants to log a win, praise or ask from rough notes, or when they want a monthly update from their wins."
---

# track-record

## Modes

Run `/track-record <mode>` by reading `references/<mode>.md` and following it. Paths in this skill are relative to the folder of this SKILL.md.

- `log`: turn rough notes into entries, with candidate wins from a second-brain vault since a start date, else of the last 7 days. Without notes, it asks a short weekly check-in.
- `digest`: write a monthly update for the manager from the month's wins.
- `harvest`: draft wins from the user's merged pull requests. Claude Code only.
- `challenge`: test wins the way a manager would, for one entry, a month or `case`.
- `criteria`: fill `criteria.md` with the company's review criteria, from a second-brain vault or the user's documents.
- `case`: build a raise or promotion case for the manager, with a private prep file, or answers to the company's review form.
- `next`: rate the evidence for each criterion of the target level as strong, thin or missing, and suggest the next steps.
- `brag`: collect every entry of a month, a quarter or a date range, else the last 6 months, into a brag document grouped by Kind.

Without a mode, run `log` when the user gives notes to record or nothing at all. Otherwise, and for a mode with no file under `references/`, list the modes above and ask which one to run.

## Data folder

The user's data lives in the data folder, written `<data>/` in this skill and its references. The data folder is the folder in `TRACK_RECORD_HOME`, or `~/track-record/` when that environment variable is unset or empty. Read the variable with a shell tool, such as `printenv TRACK_RECORD_HOME`, before the first path. Without a shell tool, the data folder is `~/track-record/`. Write the folder's own path in each command and file path, never `<data>` or the variable.

- `wins/YYYY-MM.md`: the entries of one month, newest last.
- `digests/YYYY-MM.md`: the monthly update of one month.
- `case/YYYY-MM.md`: the raise or promotion case for the review of that month, for the manager. `case/YYYY-MM-prep.md` is the user's private prep for it. `case/YYYY-MM-form.md` holds the user's answers to the company's review form for that review.
- `brag/<period>.md`: the brag document of one period, named `YYYY-MM`, `YYYY-Qn` or `YYYY-MM-DD..YYYY-MM-DD`.
- `criteria.md`: the company's review criteria, in the format of `assets/criteria-template.md`.
- `no-review-nudge`: an empty file that silences the review reminder of Claude Code, Codex and Antigravity for good. Create it when the user asks to stop that reminder.

Where no folder persists (claude.ai), return each entry in a code block, named with its month file, for the user to paste there, and work without `criteria.md`.

## First run

When the data folder does not exist, show this disclaimer before anything else, then create the folder. Where no folder persists, show it once per conversation.

> track-record helps you write down your own work. It is not legal, HR or career advice, and an entry is only as accurate as the notes behind it. In a coding agent, your files stay on your computer, but the agent sends what it reads to its model provider. On claude.ai, your notes and entries stay in the conversation, which claude.ai stores, and in the files you paste them into. Log only what your employer allows: keep out what it treats as confidential, such as customer data and unreleased plans.

## Criteria setup

When a mode other than `criteria` is chosen and `<data>/criteria.md` does not exist, offer once per conversation to set up the review criteria with `/track-record criteria`. On a yes, run `criteria` first, then the chosen mode; otherwise run the chosen mode alone. `log` works without `criteria.md`. Where no folder persists, skip the offer.

## Honesty rules

Every mode follows these rules.

- Write only what the notes, the user's answers or a linked source say. A result, number or praise the user did not give stays out.
- Keep a number as the user gave it; an estimate keeps its "about".
- Credit the user with what they did themselves, and the team with the rest.
- Name people by their role, never by their name.
- Leave a field out rather than guess it.
