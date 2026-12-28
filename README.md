# CedarLoom Vault

[![Sponsor](https://img.shields.io/badge/Sponsor-eikelandin-db61a2?logo=githubsponsors&logoColor=white)](https://github.com/sponsors/eikelandin)

Unified monorepo for Markdown knowledge vaults built on a fixed stack: **Hermes Agent**, **Obsidian**, and **git** (Linux and macOS; Windows is untested).

Full documentation: [cedarloom.github.io/vault](https://cedarloom.github.io/vault/).

## Contents

- `cli/`: `@cedarloom/vault` (`cvault`) CLI write gateway (7 commands, Node.js >= 22, `yaml` sole runtime dependency).
- `packs/second-brain/`: `cedarloom-second-brain` personal vault plugin pack (5 skills, `SessionStart` capture hook, 4 default Hermes jobs).
- `packs/wiki/`: `cedarloom-wiki` team-only wiki plugin pack (4 skills, zero hooks, 3 default Hermes jobs, PR CI workflow).
- `hermes/`: canonical `cedarloom-guard` Python plugin, `configure.mjs`, and shared guide (synced into both packs as real files).
- `hosts/`: single-source generator for Claude Code, Codex, Antigravity, and Copilot CLI catalogs and manifests.
- `docs/`: architecture decision record (`docs/adr/001-greenfield-architecture.md`) and agent notes (`docs/agents/macos-privacy.md`).
- `site/`: shared Docusaurus documentation site.

## Quick install

Install the CLI (requires Node.js 22 LTS or later):

```sh
npm install -g --ignore-scripts @cedarloom/vault@2
cvault --version
```

Add the `cedarloom-knowledge` plugin packs for your host (Claude Code, Codex, Antigravity, or Copilot CLI), then run `/brain-setup` or `/wiki-setup`. See the [Get started guide](https://cedarloom.github.io/vault/get-started) for exact commands.

## Documentation

- [Overview and feature status](https://cedarloom.github.io/vault/)
- [Get started](https://cedarloom.github.io/vault/get-started)
- [Second brain](https://cedarloom.github.io/vault/second-brain)
- [Team wiki](https://cedarloom.github.io/vault/wiki)
- [CLI reference](https://cedarloom.github.io/vault/cli)
- [Hermes and security](https://cedarloom.github.io/vault/hermes-and-security)
- [Obsidian](https://cedarloom.github.io/vault/obsidian)

## Development

```sh
pnpm install
pnpm manifests:check
pnpm build
pnpm test
python3 -m unittest discover -s test/hermes -p 'test_*.py'
```

## Acknowledgements

- [Andrej Karpathy's LLM Wiki](https://gist.github.com/karpathy/442a6bf555914893e9891c11519de94f): its pattern of an agent-maintained Markdown knowledge base shaped the personal and the team pack.
- [Agent Skills specification](https://agentskills.io/specification): its open skill directory and front matter specification is the format the packs' skills follow.

Full list: [Acknowledgements on the CedarLoom site](https://cedarloom.github.io/#acknowledgements).

## License

MIT. See [LICENSE](LICENSE).
