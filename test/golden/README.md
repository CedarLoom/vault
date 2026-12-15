# Golden vaults

Fixed notes for the tests of the parser, `sb check` and the index. Each folder is an unchanged copy of an eval fixture. Edit the source and copy it again; never edit a copy here.

## second-brain

Copies of `skills/<skill>/evals/files` in this repository, at commit 2a94b0d2f904083d0c5926be6e074da669350364.

| Folder | Source path |
|--------|-------------|
| `second-brain/ask` | `skills/ask/evals/files` |
| `second-brain/daily` | `skills/daily/evals/files` |
| `second-brain/ingest` | `skills/ingest/evals/files` |

## log-vault

`log-vault/vault` is a copy of `evals/log-vault/vault` in CedarLoom/track-record at commit 3299d5fc39ea6c4e48bd1e8d9d52d0b131cac744.

## Script parity

Written by the health and daily scripts before their port into the core, so `sb check` and `sb daily apply` are checked against the scripts' output. The Health findings have since lost their questions: `health.json` holds no `ask`, `change` or front matter fix, and `daily/after/daily/DATE.md` no `Ask` line. `DATE` stands for the day of the run; every fixture file but `inbox/fresh.txt` of the health vault was last changed on 2020-01-01 at noon.

| Path | What |
|------|------|
| `health/` | the vault of the health check's test of each kind of decay, without `inbox/fresh.txt` and `inbox/.DS_Store`, which the test writes |
| `health.json` | the check's JSON on `health/`, as `sb check --json` prints it under `health`, config `{"thresholds": {"noteLines": 20}}` |
| `daily/before/`, `daily/plan.json`, `daily/config.json` | the vault, the plan and the config keys of one daily run |
| `daily/after/` | the vault after the run |
