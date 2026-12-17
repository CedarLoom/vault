Capture-only contract:
- Read `<vault>/rules.md` before capturing. Never save secrets or content matching a `Skip:` rule.
- Write each capture to a new UTF-8 `.md` file at `<vault>/inbox/<YYYY-MM-DD>-<slug>.md`. Add a numeric suffix if the file exists; never overwrite.
- Never edit tracked notes during capture.
- The daily Hermes run files inbox notes into `topics/`, `hubs/`, `decisions/`, `research/`, and `daily/` via `cvault`.
- For questions, search the vault with `rg` and use `/brain-ask`.
