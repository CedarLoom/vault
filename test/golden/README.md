# Golden vaults

Fixed notes for the tests of the parser, `sb validate`, the index and the importer. Each folder is an unchanged copy of an eval fixture. Edit the source and copy it again; never edit a copy here.

## second-brain

Copies of `skills/<skill>/evals/files` in this repository, at commit 2a94b0d2f904083d0c5926be6e074da669350364.

| Folder | Source path |
|--------|-------------|
| `second-brain/ask` | `skills/ask/evals/files` |
| `second-brain/daily` | `skills/daily/evals/files` |
| `second-brain/employer` | `skills/employer/evals/files` |
| `second-brain/ingest` | `skills/ingest/evals/files` |

## track-record

Copies from CedarLoom/track-record at commit 3299d5fc39ea6c4e48bd1e8d9d52d0b131cac744. Each case folder holds the seed that the case's `seed.sh` copies into the run's home: its `track-record/` folder and, for log-vault, its `vault/` folder.

| Folder | Source path |
|--------|-------------|
| `track-record/brag` | `evals/brag` |
| `track-record/case` | `evals/case` |
| `track-record/challenge` | `evals/challenge` |
| `track-record/criteria` | `evals/criteria` |
| `track-record/digest` | `evals/digest` |
| `track-record/harvest` | `evals/harvest` |
| `track-record/log` | `evals/log` |
| `track-record/log-check-in` | `evals/log-check-in` |
| `track-record/log-keeps` | `evals/log-keeps` |
| `track-record/log-vault` | `evals/log-vault` |
| `track-record/next` | `evals/next` |
| `track-record/SKILL.md` | `skills/track-record/SKILL.md` |

The career skill's honesty check compares against `track-record/SKILL.md`, the blob 347a9aea96b24806a531c2fec7726ebf95d1f07f.

## Script parity

Written by the health, daily and dashboard scripts before their port into the core, so `sb health`, `sb daily apply` and `sb dashboard` are checked against the scripts' output. The dashboard page has since loaded Chart.js from its installed package instead of inlining it; `CHART_JS` stands for that file's URL. `DATE` stands for the day of the run, `WEEK` for the Monday of its week in the dashboard's trend; every fixture file but `inbox/fresh.txt` of the health vault was last changed on 2020-01-01 at noon.

| Path | What |
|------|------|
| `health/` | the vault of the health check's test of each kind of decay, without `inbox/fresh.txt` and `inbox/.DS_Store`, which the test writes |
| `health.json` | the check's JSON line on `health/`, config `{"templates": ["crm"], "thresholds": {"noteLines": 20}}` |
| `daily/before/`, `daily/plan.json`, `daily/config.json` | the vault, the plan and the config keys of one daily run |
| `daily/after/` | the vault after the run |
| `dashboard/` | the vault of the dashboard test's fixture |
| `dashboard.html` | the page on `dashboard/`, config `{"templates": []}`, vault folder `vault` |
