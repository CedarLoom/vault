# macOS privacy block on ~/Desktop and ~/Documents

macOS privacy protection blocks scheduled jobs from reading or writing under `~/Desktop` and `~/Documents`. A vault there works in an interactive session and fails in a scheduled run.

- `checkVaultPath` in `scripts/vault.mjs` refuses such a vault on macOS. It resolves symlinks first, dangling ones too, and compares case-insensitively. So `~/documents/brain` and a link into `~/Documents` are refused as well.
- Keep these cases refused when you change the check. `test/vault.test.mjs` covers them and runs only on macOS, so the weekly macOS CI run on main is the one that fails. Run it on a Mac before you push such a change.
- Never suggest a vault under these two folders in a skill, a doc or an example.
