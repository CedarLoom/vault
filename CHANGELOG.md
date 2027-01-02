# Changelog

## [2.2.3](https://github.com/CedarLoom/vault/compare/v2.2.2...v2.2.3) (2027-01-02)


### Bug fixes

* **site:** update ws to 7.5.16 and 8.23.4 ([#149](https://github.com/CedarLoom/vault/issues/149)) ([011ffa8](https://github.com/CedarLoom/vault/commit/011ffa8e9a3e97a8ec8357bd2c1287e517c5ffab))

## [2.2.2](https://github.com/CedarLoom/vault/compare/v2.2.1...v2.2.2) (2026-12-28)


### Documentation

* **site:** a search index for the CedarLoom site, and acknowledgements in the README ([#142](https://github.com/CedarLoom/vault/issues/142)) ([2ef748b](https://github.com/CedarLoom/vault/commit/2ef748b8e9f745c982a9c17c7b277ffd8a85970e))

## [2.2.1](https://github.com/CedarLoom/vault/compare/v2.2.0...v2.2.1) (2026-12-26)


### Bug fixes

* **cli:** check notes whose file name holds a decomposed accent ([#140](https://github.com/CedarLoom/vault/issues/140)) ([7bb96d2](https://github.com/CedarLoom/vault/commit/7bb96d28b4c55490ce116edcff777864390c0889))
* **cli:** commit renames and deletions that are already staged ([#138](https://github.com/CedarLoom/vault/issues/138)) ([7bf412d](https://github.com/CedarLoom/vault/commit/7bf412d908c1b87653f4fc32f4a25d10d749fe3b))
* **cli:** refuse a hooks path that skips the pre-commit check ([#137](https://github.com/CedarLoom/vault/issues/137)) ([f3d87bd](https://github.com/CedarLoom/vault/commit/f3d87bd2cebe552bf4cfef111d870535132abdb4))

## [2.2.0](https://github.com/CedarLoom/vault/compare/v2.1.0...v2.2.0) (2026-12-24)


### Features

* **site:** link the page on supporting the project ([#125](https://github.com/CedarLoom/vault/issues/125)) ([2416ba0](https://github.com/CedarLoom/vault/commit/2416ba0d2c9214bbc869070696bd886771e14d91))
* **site:** the Products menu shows the main products only ([#129](https://github.com/CedarLoom/vault/issues/129)) ([526d68c](https://github.com/CedarLoom/vault/commit/526d68c127154c2cf08224d0597aee8d423d56b4))


### Documentation

* a leaner AGENTS.md ([#127](https://github.com/CedarLoom/vault/issues/127)) ([29c58b2](https://github.com/CedarLoom/vault/commit/29c58b2abb1d5909ed1662d18a1e4d4980516dbc))

## [2.1.0](https://github.com/CedarLoom/vault/compare/v2.0.1...v2.1.0) (2026-12-21)


### Features

* **site:** the shared product switcher from @cedarloom/brand ([#110](https://github.com/CedarLoom/vault/issues/110)) ([9f060e2](https://github.com/CedarLoom/vault/commit/9f060e2a5e97f22cd0669908486cc324b30aae7e))

## [2.0.1](https://github.com/CedarLoom/vault/compare/v2.0.0...v2.0.1) (2026-12-18)


### Documentation

* write down the CI deviations from the shared checklist ([#105](https://github.com/CedarLoom/vault/issues/105)) ([1990975](https://github.com/CedarLoom/vault/commit/1990975a9dc1086ce7ad16f3238002c2e2e22a78))

## [2.0.0](https://github.com/CedarLoom/vault/compare/v1.0.0...v2.0.0) (2026-12-17)


### ⚠ BREAKING CHANGES

* reset CedarLoom/vault into unified greenfield knowledge-stack monorepo ([#95](https://github.com/CedarLoom/vault/issues/95))

### Features

* **cli:** cvault check --ci for a review pull request ([#82](https://github.com/CedarLoom/vault/issues/82)) ([e264980](https://github.com/CedarLoom/vault/commit/e264980ceb1ec2e7baf2bbd8971cddf4b416770d))
* **cli:** cvault session end commits the session's edits ([#84](https://github.com/CedarLoom/vault/issues/84)) ([aed0698](https://github.com/CedarLoom/vault/commit/aed0698c8e92e131771d99668e58fdbe42512731))
* **core:** add-only source files in a refused folder ([#78](https://github.com/CedarLoom/vault/issues/78)) ([a4da6eb](https://github.com/CedarLoom/vault/commit/a4da6eb3aa25607e1f4f15a6c39aa3c308d8af48))
* **core:** cvault note rewrite edits a section or a property in place on a team review branch ([#85](https://github.com/CedarLoom/vault/issues/85)) ([729d269](https://github.com/CedarLoom/vault/commit/729d2690be9fa9dacb5db212cde678eee6b67c66))
* **core:** cvault note rewrite removes a section another note keeps ([#87](https://github.com/CedarLoom/vault/issues/87)) ([739c773](https://github.com/CedarLoom/vault/commit/739c77379d815f0e083cb8da009743ad61b35202))
* **core:** the rules screen matches whole words and phrases ([#76](https://github.com/CedarLoom/vault/issues/76)) ([30e3169](https://github.com/CedarLoom/vault/commit/30e31696ca34916e0692176e77e744e0bc373241))
* reset CedarLoom/vault into unified greenfield knowledge-stack monorepo ([#95](https://github.com/CedarLoom/vault/issues/95)) ([99ed280](https://github.com/CedarLoom/vault/commit/99ed28067c0b329836eb2ce2afcde1b276023154))


### Bug fixes

* **core:** screen phrases across a change of case, after [#76](https://github.com/CedarLoom/vault/issues/76) ([#83](https://github.com/CedarLoom/vault/issues/83)) ([d28d50d](https://github.com/CedarLoom/vault/commit/d28d50d981eac50cce660b7c50208c6c8085bc06))
* **release:** bump generated plugin manifests in release-please config ([#96](https://github.com/CedarLoom/vault/issues/96)) ([11cee0d](https://github.com/CedarLoom/vault/commit/11cee0d5c98d7e94b79be528bf3c978b69c739e4))
* **release:** drop release-as 1.0.0 so release PRs compute the next version ([#80](https://github.com/CedarLoom/vault/issues/80)) ([9e95901](https://github.com/CedarLoom/vault/commit/9e959019f7798c52f5386c6d35cbce5b549c5da2))

## [1.0.0](https://github.com/CedarLoom/vault/compare/v0.5.0...v1.0.0) (2026-12-17)


### Bug fixes

* **cli:** cvault --help and -h print the usage and the commands ([#57](https://github.com/CedarLoom/vault/issues/57)) ([44a898f](https://github.com/CedarLoom/vault/commit/44a898f2723509c52c044a79d946034528e8edbc))
* **core:** a batch makes a new folder once when several of its notes share it ([#64](https://github.com/CedarLoom/vault/issues/64)) ([595ce1f](https://github.com/CedarLoom/vault/commit/595ce1f127d4d66d8f4459fb403d4fe1820f166c))
* **core:** a batch's new notes share a new folder in any case, and a made folder is checked before reuse ([#65](https://github.com/CedarLoom/vault/issues/65)) ([cf01e35](https://github.com/CedarLoom/vault/commit/cf01e3567127b8fce28ff330c29a07866af50c73))
* **core:** a missing note is named in the error, not its real path ([#55](https://github.com/CedarLoom/vault/issues/55)) ([fd69069](https://github.com/CedarLoom/vault/commit/fd6906937393dea84e05567f1633e43456b88946))
* **core:** check and Health summaries count one note, finding or file in the singular ([#56](https://github.com/CedarLoom/vault/issues/56)) ([07d5e94](https://github.com/CedarLoom/vault/commit/07d5e946e2fdcf078804f8440b93f5d20dcf3360))
* **core:** keep raw inbox and archive files out of git and commit the Obsidian presets ([#63](https://github.com/CedarLoom/vault/issues/63)) ([da9642a](https://github.com/CedarLoom/vault/commit/da9642a78e08e5b3ab957d6339e6847c71d5115c))


### Documentation

* add the Sponsor badge to the README ([#50](https://github.com/CedarLoom/vault/issues/50)) ([f1ea1d3](https://github.com/CedarLoom/vault/commit/f1ea1d3cfbc6053001d95f975944c3e075fdf0d0))
* final pass docs, a command table with status tags ([#59](https://github.com/CedarLoom/vault/issues/59)) ([3f32b2b](https://github.com/CedarLoom/vault/commit/3f32b2b2fa5bbc99ea8b84586f15052ead108c0c))
* GitHub Pages site for vault at /vault/ ([#66](https://github.com/CedarLoom/vault/issues/66)) ([b659906](https://github.com/CedarLoom/vault/commit/b659906431d06386dfb95dea0b4d712e06d5a0fb))
* the shared and team profiles are Stable ([#68](https://github.com/CedarLoom/vault/issues/68)) ([6d59371](https://github.com/CedarLoom/vault/commit/6d5937148d557c32a6c4496f83666de218185243))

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
