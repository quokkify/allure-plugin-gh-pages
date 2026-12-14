# Changelog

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
