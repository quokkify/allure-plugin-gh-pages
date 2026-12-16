# Changelog

## [0.2.1](https://github.com/quokkify/allure-plugin-gh-pages/compare/v0.2.0...v0.2.1) (2026-12-16)

<!-- project-toolkit:release-notes v2 source=34b76b98b46bd8776a69cd241f307619b70d42be -->
**At a glance:** 1 internal

<details><summary>Internal changes (1 PR)</summary>

**Maintenance**

- **release:** switch to the dev to main release flow ([#8](https://github.com/quokkify/allure-plugin-gh-pages/pull/8))

</details>

## [0.2.0](https://github.com/quokkify/allure-plugin-gh-pages/compare/v0.1.0...v0.2.0) (2026-12-14)

<!-- project-toolkit:release-notes v2 -->
**At a glance:** 2 new · 1 fixed

### ✨ New

- add a publish command for an existing directory
- **cli:** publish an existing directory to GitHub Pages

### 🐛 Fixed

- redact the token, prefix every error line and report unchanged publishes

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
