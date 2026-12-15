# macOS privacy block on ~/Desktop and ~/Documents

macOS privacy protection blocks scheduled jobs from reading or writing under `~/Desktop` and `~/Documents`. A vault there works in an interactive session and fails in a scheduled run.

- `checkVaultPath` accepts such a vault; `privacyWarning` in `packages/core/src/vault.ts` warns about it on macOS, and `sb init` and `sb check` print that warning on stderr (`sb check --json` as `scheduler.warning`). No session or daily run prints it. `privacyWarning` resolves symlinks first, dangling ones too, compares case-insensitively and, against these two folders, reads `/System/Volumes/Data/Users/...` as `/Users/...`. So `~/documents/brain`, a link into `~/Documents` and `/System/Volumes/Data/Users/<you>/Documents/brain` get the warning as well.
- Keep these cases warned when you change the check. `packages/core/test/vault.test.ts` covers the vault, `packages/cli/test/setup.test.ts` and `packages/cli/test/check.test.ts` the warning of `sb init` and `sb check`, and `packages/cli/test/daily-run.test.ts` a daily run in such a vault. They run only on macOS, and no CI job runs on macOS. Run them on a Mac before you push such a change: `pnpm vt packages/core 'on macOS'` and `pnpm vt packages/cli 'on macOS'`.
- Never suggest a vault under these two folders in a skill, a doc or an example.
