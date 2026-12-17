# Changelog

## [0.5.0](https://github.com/CedarLoom/vault/compare/v0.4.0...v0.5.0) (2026-12-17)


### ⚠ BREAKING CHANGES

* **core:** cvault note append keeps CRLF, holds rows by their text and caps a plan ([#49](https://github.com/CedarLoom/vault/issues/49))

### Features

* **cli:** cvault note append adds planned lines under headings of any schema note ([#47](https://github.com/CedarLoom/vault/issues/47)) ([e056c73](https://github.com/CedarLoom/vault/commit/e056c73f8fe07ee979a8ed6ff5db0e7653b1b5f3))


### Bug fixes

* **core:** cvault note append keeps CRLF, holds rows by their text and caps a plan ([#49](https://github.com/CedarLoom/vault/issues/49)) ([c835e07](https://github.com/CedarLoom/vault/commit/c835e07e1120b91e862e260cfc2e9e7e3ed13806))

## [0.4.0](https://github.com/CedarLoom/vault/compare/v0.3.0...v0.4.0) (2026-12-16)


### ⚠ BREAKING CHANGES

* schema.json version 2 drives note kinds, record fields and the config folder ([#36](https://github.com/CedarLoom/vault/issues/36))
* trim cvault to what its callers use ([#34](https://github.com/CedarLoom/vault/issues/34))

### Features

* **cli:** cvault note add creates one new note of a known kind ([#39](https://github.com/CedarLoom/vault/issues/39)) ([67fa210](https://github.com/CedarLoom/vault/commit/67fa210c21438e15e12f3824d38ae2dc2d056e04))
* **core,index:** link-broken and note-orphan checks, and note search ([#43](https://github.com/CedarLoom/vault/issues/43)) ([587fdaa](https://github.com/CedarLoom/vault/commit/587fdaae3037b34ce77216152f79a01a8e6f8e05))
* **core:** obsidian prepare copies every file of a product's obsidian folder ([#42](https://github.com/CedarLoom/vault/issues/42)) ([972896c](https://github.com/CedarLoom/vault/commit/972896cf59992a8fb6ee225f75a8fc1a78f3247d))
* schema.json version 2 drives note kinds, record fields and the config folder ([#36](https://github.com/CedarLoom/vault/issues/36)) ([63d70a5](https://github.com/CedarLoom/vault/commit/63d70a552ac1f8710979f4c43724377a55933082))


### Bug fixes

* **core:** a template variable in a link target is no broken link ([#46](https://github.com/CedarLoom/vault/issues/46)) ([8c04043](https://github.com/CedarLoom/vault/commit/8c04043051aece6a7bc85382e04e1aea6d566e9c))
* **screen:** match Slack webhook credential path and drop unused test bindings ([#44](https://github.com/CedarLoom/vault/issues/44)) ([1e4f6c9](https://github.com/CedarLoom/vault/commit/1e4f6c9e83ad029554103844df2a91587e28d34c))


### Refactoring

* trim cvault to what its callers use ([#34](https://github.com/CedarLoom/vault/issues/34)) ([3325dca](https://github.com/CedarLoom/vault/commit/3325dca48b08aa4081029863e2b84cfa831f383d))

## [0.3.0](https://github.com/CedarLoom/vault/compare/v0.2.0...v0.3.0) (2026-12-16)


### Features

* **cli:** decision supersede takes --owner ([#18](https://github.com/CedarLoom/vault/issues/18)) ([4f4a3e0](https://github.com/CedarLoom/vault/commit/4f4a3e0f9c337de3303a16fca5cdf27ba57e7b08))

## [0.2.0](https://github.com/CedarLoom/vault/compare/v0.1.0...v0.2.0) (2026-12-16)


### Features

* **core:** a team vault commits batches on its review branch, and decisions name an owner ([#15](https://github.com/CedarLoom/vault/issues/15)) ([cf62443](https://github.com/CedarLoom/vault/commit/cf624433b4cbe2336ed9bf659609486e759375e0))

## 0.1.0 (2026-12-16)


### ⚠ BREAKING CHANGES

* move CLI and packages to CedarLoom/vault as cvault ([#1](https://github.com/CedarLoom/vault/issues/1))

### Features

* **core:** a shared or team vault keeps no people notes ([#10](https://github.com/CedarLoom/vault/issues/10)) ([420d4a8](https://github.com/CedarLoom/vault/commit/420d4a8d8180330d9d57c6036d724231517157f5))
* **core:** a shared vault pulls before and pushes after each batch ([#8](https://github.com/CedarLoom/vault/issues/8)) ([5057f36](https://github.com/CedarLoom/vault/commit/5057f36eaf692cc96e337d362b4fb8441df1bea2))
* **core:** cvault check reports notes untouched for 90 days in a team vault ([#9](https://github.com/CedarLoom/vault/issues/9)) ([754aa08](https://github.com/CedarLoom/vault/commit/754aa085c716a8c47c0e57dd7bff4dc2fb24e8bd))
* move CLI and packages to CedarLoom/vault as cvault ([#1](https://github.com/CedarLoom/vault/issues/1)) ([e696f4d](https://github.com/CedarLoom/vault/commit/e696f4d4888018d959c286894ef544906cfb499f))
