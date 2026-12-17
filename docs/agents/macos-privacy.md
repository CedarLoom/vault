# macOS privacy rules for `~/Desktop` and `~/Documents`

macOS Transparency, Consent, and Control (TCC) blocks background scheduled jobs (such as Hermes Agent cron runs) from reading or writing files under `~/Desktop` and `~/Documents`.

A vault stored in either folder works during an interactive terminal session and fails when executed by a background scheduler.

- Place vaults outside `~/Desktop` and `~/Documents` (for example `~/second-brain` or `~/team-wiki`).
- `cvault init` accepts a path under those folders on macOS and prints a warning to stderr.
- Both `brain-setup` and `wiki-setup` warn on macOS when a chosen vault path is under `~/Desktop` or `~/Documents`.
- Do not suggest `~/Desktop` or `~/Documents` in skills, docs, or examples.
