---
name: brain-ingest
description: Capture pasted notes, excerpts, or files into the personal vault inbox without editing tracked notes.
---

# brain-ingest

Capture raw input into the vault inbox for later filing by `brain-daily`. Never edit tracked notes directly during capture.

## Steps

1. Read `$CVAULT_HOME/config.json` (default `~/.config/cvault/config.json`) to locate `<vault>` and confirm `mode` is `"personal"`. If missing or invalid, tell the user to run `/brain-setup` and stop.
2. Read `<vault>/rules.md` if present. Check the input against every `Skip:` rule and for obvious secrets (keys, tokens, passwords in URLs, JWTs, bearer tokens). If anything matches, refuse to save it and report only the rule name or secret kind (never repeat secret values).
3. Choose a filename: `<vault>/inbox/<YYYY-MM-DD>-<slug>.md`, using today's date and a short lowercase ASCII kebab-case slug.
4. Check whether the file already exists. If it does, append `-2`, `-3`, and so on until the path is unused. Never overwrite an existing file.
5. Write the UTF-8 Markdown file with a brief provenance header followed by the captured text:
   ```markdown
   Captured: <YYYY-MM-DD>
   Source: <origin, URL, file name, or "direct note">

   <captured content>
   ```
6. Reply with the saved inbox path and note that `brain-daily` will file it.
