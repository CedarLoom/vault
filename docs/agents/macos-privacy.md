# macOS privacy block on ~/Desktop and ~/Documents

macOS privacy protection blocks scheduled jobs from reading or writing under `~/Desktop` and `~/Documents`. A vault there works in an interactive session and fails in a scheduled run.

- `checkVaultPath` refuses such a vault on macOS, and such an exports folder. It resolves symlinks first, dangling ones too, and compares case-insensitively. So `~/documents/brain` and a link into `~/Documents` are refused as well. `sb` runs the copy in `packages/core/src/vault.ts`; the scripts run the copy in `scripts/shared.mjs` until they move into the core. Change both alike.
- Keep these cases refused when you change the check. `packages/core/test/vault.test.ts` and `packages/core/test/inbox.test.ts` cover the core copy for the vault and the exports folder, and `test/daily.test.mjs` the script copy for the vault. They run only on macOS, and no CI job runs on macOS. Run them on a Mac before you push such a change: `pnpm vt packages/core 'on macOS'` and `pnpm vt test/daily 'on macOS'`.
- Never suggest a vault under these two folders in a skill, a doc or an example.
