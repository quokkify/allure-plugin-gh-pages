# Changelog

## [0.2.0](https://github.com/quokkify/allure-plugin-gh-pages/compare/v0.1.0...v0.2.0) (2026-12-14)


### ✨ Features

* add a publish command for an existing directory ([d2c7263](https://github.com/quokkify/allure-plugin-gh-pages/commit/d2c7263ad7fcc051f98dd49fedb66deea849ab32))
* **cli:** publish an existing directory to GitHub Pages ([10c4359](https://github.com/quokkify/allure-plugin-gh-pages/commit/10c43592cbacac60eb9680fbf15ce4e7f035b569))


### 🐛 Bug Fixes

* redact the token, prefix every error line and report unchanged publishes ([5d337d9](https://github.com/quokkify/allure-plugin-gh-pages/commit/5d337d91c68e7806250965ea951d1ddb01bffaa2))

## 0.1.0 (2026-12-14)

<!-- project-toolkit:release-notes v2 -->
**At a glance:** 5 new · 5 fixed · 2 internal

### ✨ New

- add gh-pages plugin
- add package scaffold and option resolution
- add retention selection
- **plugin:** publish Allure reports to GitHub Pages in allure generate
- publish directory to pages branch

### 🐛 Fixed

- fail when publication was requested but no report was produced
- harden git isolation and symlink handling in publish
- run every git call inside the controlled clone and cover the retry path
- skip on missing token before type validation, trim README
- tighten option validation

<details><summary>Internal changes (2 PRs)</summary>

**Maintenance**

- add npm packaging metadata
- initial commit

</details>
