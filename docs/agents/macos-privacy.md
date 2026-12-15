# macOS privacy block on ~/Desktop and ~/Documents

macOS privacy protection blocks scheduled jobs from reading or writing under `~/Desktop` and `~/Documents`. A vault there works in an interactive session and fails in a scheduled run.

- `checkVaultPath` refuses such a vault on macOS, and such an exports folder. It resolves symlinks first, dangling ones too, compares case-insensitively and, against these two folders, reads `/System/Volumes/Data/Users/...` as `/Users/...`. So `~/documents/brain`, a link into `~/Documents` and `/System/Volumes/Data/Users/<you>/Documents/brain` are refused as well. `sb` runs it from `packages/core/src/vault.ts`.
- Keep these cases refused when you change the check. `packages/core/test/vault.test.ts` and `packages/core/test/inbox.test.ts` cover the vault and the exports folder, and `packages/cli/test/daily-run.test.ts` the daily run's vault. They run only on macOS, and no CI job runs on macOS. Run them on a Mac before you push such a change: `pnpm vt packages/core 'on macOS'` and `pnpm vt packages/cli 'on macOS'`.
- Never suggest a vault under these two folders in a skill, a doc or an example.
