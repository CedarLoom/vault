# Golden vaults

Fixed notes for the tests of the parser, `cvault check` and the index. Each folder is an unchanged copy of an eval fixture. Edit the source and copy it again; never edit a copy here.

## second-brain

Copies of `skills/<skill>/evals/files` in CedarLoom/second-brain, at commit 2a94b0d2f904083d0c5926be6e074da669350364.

| Folder | Source path |
|--------|-------------|
| `second-brain/ask` | `skills/ask/evals/files` |
| `second-brain/daily` | `skills/daily/evals/files` |
| `second-brain/ingest` | `skills/ingest/evals/files` |

## log-vault

`log-vault/vault` is a copy of `evals/log-vault/vault` in CedarLoom/track-record at commit 3299d5fc39ea6c4e48bd1e8d9d52d0b131cac744.

## Script parity

`daily/` was written by the daily script before its port into the core, so `cvault daily apply` is checked against the script's output; its Health line counts the findings of today's check. `health.json` is the output of the check that reads the vault's `schema.json`, reviewed by hand. `DATE` stands for the day of the run; every fixture file but `inbox/fresh.txt` of the health vault was last changed on 2020-01-01 at noon.

| Path | What |
|------|------|
| `health/` | the vault of the health check's test of each kind of decay, without `inbox/fresh.txt` and `inbox/.DS_Store`, which the test writes |
| `health.json` | the findings, unreadable and notChecked of `cvault check --json` on `health/` |
| `daily/before/`, `daily/plan.json`, `daily/config.json` | the vault, the plan and the config keys of one daily run |
| `daily/after/` | the vault after the run |
