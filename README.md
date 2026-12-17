# CedarLoom Vault

[![Sponsor](https://img.shields.io/badge/Sponsor-eikelandin-db61a2?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/eikelandin)

Monorepo for the `@cedarloom/vault` (`cvault`) CLI, the shared Hermes Agent guard, and the `cedarloom-second-brain` and `cedarloom-wiki` plugin packs for Hermes Agent, Obsidian, and git.

Documentation: [cedarloom.github.io/vault](https://cedarloom.github.io/vault/).

## Repository layout

- `cli/`: `@cedarloom/vault` (`cvault`) CLI package (Node >= 22, `yaml` sole runtime dependency).
- `hermes/`: canonical Hermes Agent guard plugin, configurator, and guide (synced into both packs).
- `hosts/`: single-source manifest generator for Claude Code, Codex, Antigravity, and Copilot CLI.
- `packs/second-brain/`: personal vault plugin pack.
- `packs/wiki/`: team wiki plugin pack.
- `site/`: documentation site (Docusaurus).
- `test/`: CLI, Hermes, manifest, hook, and pack tests.

## Development

```sh
pnpm install
pnpm manifests:check
pnpm build
pnpm test
python3 -m unittest discover -s test/hermes -p 'test_*.py'
```

## License

MIT. See [LICENSE](LICENSE).
