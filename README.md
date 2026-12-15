# @quokkify/allure-plugin-gh-pages

An Allure Report 3 plugin that publishes the generated report to a directory on a GitHub Pages branch.

Publication happens inside `allure generate`: when the command finishes, the plugin copies the report
output into the chosen directory of the Pages branch and pushes it. The plugin also tells Allure the
public address of the report, so other tools in the same run can link to it.

## Requirements

- Node.js >= 22.18
- Allure 3 (`allure` >= 3.34.1)
- `git` on `PATH`
- A token with `contents: write` on the repository (`GITHUB_TOKEN` of a job with that permission works)

## Install

Add the plugin as a dev dependency next to `allure`:

```sh
npm install --save-dev allure @quokkify/allure-plugin-gh-pages
```

For a project that is not a Node project, keep a small `package.json` only for the report tooling, for
example `.github/allure/package.json`, and install there.

## Usage

```js
// allurerc.mjs
export default {
  name: "My report",
  output: "./allure-report",
  plugins: {
    awesome: { options: {} },
    "gh-pages": {
      import: "@quokkify/allure-plugin-gh-pages",
      options: { dir: process.env.ALLURE_PAGES_DIR, keep: 20 },
    },
  },
};
```

Do not set `publish: true` on the report plugin (`awesome`): the report is published by this plugin.

GitHub Actions step:

```yaml
- run: npx allure generate --config .github/allure/allurerc.mjs
  env:
    GITHUB_TOKEN: ${{ github.event.pull_request.head.repo.full_name == github.repository && github.token || '' }}
    ALLURE_PAGES_DIR: ${{ github.event.pull_request.head.repo.full_name == github.repository && format('allure/pr-{0}', github.event.pull_request.number) || '' }}
```

In a `pull_request` workflow the token and the directory are provided only for pull requests from the same
repository. On a fork pull request both variables are empty, so the plugin skips publication, prints one
line with the reason and leaves the exit code unchanged. (A fork pull request only gets a read-only
token, so passing it would make the push fail and turn the job red.)

`GITHUB_REPOSITORY` is set by GitHub Actions and is used to find the repository and to build the report
address. To comment on the pull request, `allure-framework/allure-action` can render the comment; point
its `remote-href` input at the published address
(`https://<owner>.github.io/<repo>/<dir>/`, the value the plugin sets as the report URL).

## Options

| Option       | Default                                         | Meaning |
| ------------ | ----------------------------------------------- | ------- |
| `dir`        | none                                            | Destination directory in the branch, for example `allure/pr-42`. Required for publication; without it publication is skipped. A leading `./` and trailing `/` are removed. Segments may contain letters, digits, `.`, `_`, `-`; `..`, `.git` and segments starting with `-` are rejected. |
| `branch`     | `gh-pages`                                      | Pages branch. Created as an orphan branch if it does not exist. |
| `keep`       | `0`                                             | Number of `pr-N` directories to keep next to `dir`, counting the one being published. `0` disables cleanup. Requires the last segment of `dir` to be `pr-N`. |
| `token`      | `GITHUB_TOKEN`                                  | Token used to push. Without a token (option or environment) publication is skipped. |
| `repository` | `GITHUB_REPOSITORY`                             | `owner/repo` to push to. |
| `remoteUrl`  | `$GITHUB_SERVER_URL/<repository>.git`           | Remote to push to. `GITHUB_SERVER_URL` defaults to `https://github.com`. Must not start with `-` or embed credentials in an `http(s)` URL. |
| `baseUrl`    | `https://<owner>.github.io/<repo>`              | Base of the public report address. The report URL is `<baseUrl>/<dir>/`. |
| `enabled`    | Allure option                                   | Standard Allure plugin switch; disables the plugin entirely. |

Environment variables read: `GITHUB_TOKEN`, `GITHUB_REPOSITORY`, `GITHUB_SERVER_URL`. Proxy and CA
variables (`HTTP_PROXY`, `HTTPS_PROXY`, `NO_PROXY`, `SSL_CERT_FILE` and similar) are passed on to `git`.

## Publishing a directory without Allure

The package also installs an `allure-gh-pages` command that publishes an existing directory to the
Pages branch, with the same isolated clone, token handling and retention as the plugin. It does not need
Allure and does not load the plugin API.

```sh
allure-gh-pages publish <directory> --dir <destination> [--branch <name>] [--keep <n>] [--repository <owner/repo>] [--remote-url <url>]
```

`<directory>` is resolved against the current working directory of the process.

| Option         | Default                               | Meaning |
| -------------- | ------------------------------------- | ------- |
| `--dir`        | none, required                        | Destination directory in the branch, validated like the `dir` option. |
| `--branch`     | `gh-pages`                            | Pages branch. |
| `--keep`       | `0`                                   | Same as the `keep` option: only digits are accepted, and a value above `0` requires `--dir` to end in `pr-N`. |
| `--repository` | `GITHUB_REPOSITORY`                   | `owner/repo` to push to. |
| `--remote-url` | `$GITHUB_SERVER_URL/<repository>.git` | Remote to push to; same restrictions as the `remoteUrl` option. |
| `--help`       |                                       | Print usage and exit with code 0. |

There is no token option: the token is read only from `GITHUB_TOKEN`. The command also reads
`GITHUB_REPOSITORY` and `GITHUB_SERVER_URL`; other variables are not passed to option resolution.

Exit codes:

- `0`: published, or nothing changed since the last publication.
- `1`: publication failed: the push was rejected, the remote does not exist, the source directory does not
  exist or is empty, or it contains a symbolic link, a special file or a `.git` entry.
- `2`: invalid arguments, an invalid option value, `GITHUB_TOKEN` not set, or `--dir` not set.

Every error line starts with `[gh-pages] `. With exit code 2 the command prints the reason and a hint to run
`allure-gh-pages --help`; the full usage text is printed only for `--help`. On success the command prints one
line, `Published <directory> to <dir> on <branch>; pruned <N>`; when the branch already has the same content it
prints `Nothing to publish: <dir> on <branch> is already up to date` instead. The token is not printed: it is
replaced with `***` in error messages.

Install the package as a pinned dev dependency first, then run the installed binary:

```yaml
- run: npm ci
- run: npx --no-install allure-gh-pages publish allure-report --dir "allure/pr-${{ github.event.pull_request.number }}" --keep 20
  env:
    GITHUB_TOKEN: ${{ github.token }}
```

Never run a bare `npx allure-gh-pages` without the package installed: the command name is not the package
name, so `npx` would download an unrelated unscoped package called `allure-gh-pages` from the registry and run
it with your token in its environment. `--no-install` makes `npx` fail instead.

Differences from the plugin:

- The plugin skips quietly when `dir` or the token is missing. The command never skips: a missing token or
  `--dir` is an error with exit code 2.
- The plugin refuses to publish an output directory without `index.html`. The command publishes any
  non-empty directory of regular files and directories.

## Behavior

- Publication is skipped, with one log line giving the reason, when `dir` is not set or when there is no
  token. The exit code is not changed.
- If publication was requested but the output directory is missing, not a directory, empty, or has no
  `index.html` at its root or in an immediate subdirectory, nothing is published and this counts as a
  failure: the reason is printed and the process exits with code 1. If the exit code is already non-zero,
  the reason is printed as an informational line and the code is kept. An existing published directory is
  never replaced by an empty or partial one.
- Invalid options (unsafe `dir`, bad branch name, `keep` without a `pr-N` directory, unknown repository,
  malformed `remoteUrl` or `baseUrl`) print an error and the process exits with code 1.
- If publication was requested and fails, the error is printed and the process exits with code 1. The
  message lists both likely causes when the remote rejects the push: a token without `contents: write`, or
  a ruleset or branch protection on the Pages branch.
- Publication runs after `allure generate` has finished, including when `allure generate` itself ends
  with a non-zero code (for example a quality gate). The original non-zero code is kept.
- The plugin publishes whenever the report is generated outside real-time mode, including the final
  report of `allure run`. It never publishes from real-time updates (`allure watch`).
- If `start` is called more than once in a process, publication still happens once.
- If the report has not changed since the last publication, no commit is made and this counts as success.

## How publishing works

- The plugin works in an isolated temporary clone of the Pages branch and removes it afterwards. Your
  working tree and git configuration are not used.
- The token reaches `git` only through a `GIT_ASKPASS` script and an environment variable of the `git`
  child process. It is not put in arguments or in the remote URL, and it is replaced with `***` in error output.
- Hooks are disabled (`core.hooksPath` points to an empty directory, commits and pushes use `--no-verify`),
  system and global git configuration are ignored, and the child process gets a reduced environment.
- The destination directory is replaced entirely. Sibling directories are not touched.
- Retention considers only sibling directories named `pr-N`, ordered by the time of their last commit
  (ties broken by name). The directory being published always counts as the newest. Other directories,
  such as `main`, are never removed.
- A `.nojekyll` file is created at the branch root.
- The push uses `--force-with-lease` against the branch tip that was read. If it is rejected, the plugin
  fetches the new tip, rebases (or merges, for unrelated histories) and tries again, up to 3 attempts. A permission error
  fails at once.
- The commit is authored by `github-actions[bot]`.
- The report directory must contain only regular files and directories: symlinks, special files and
  `.git` entries are rejected. A symlink in the Pages branch on the destination path is rejected too.

## Limitations

- The plugin relies on the Allure CLI not calling `process.exit()` before the `beforeExit` event. If a
  future Allure version does, the run fails with exit code 1 and an explanatory message instead of
  silently skipping publication.
- GitHub Pages may serve the new report a few minutes after the push.
- Allure history is not stored in the Pages branch.
- The plugin cannot tell a fork pull request from a trusted one. Provide the token and `dir` only for
  same-repository pull requests, as in the workflow example, so that publication is skipped on forks.

## Permissions

The job that runs `allure generate` needs `contents: write`. Never give that token to a job that builds
a report from untrusted results, such as results produced by a fork pull request: the report is
generated by code and configuration in that job, and the token can push to the repository.

## Contributing and releases

Pull requests target `dev` and are squash-merged. `main` holds the last release and receives only
release pull requests. A maintainer cuts a release by running the `Release` workflow on `dev`: it
creates `release/X.Y.Z` with the new `CHANGELOG.md` section and opens the pull request `Release X.Y.Z`
into `main`. Merging it with a merge commit tags `vX.Y.Z`, creates the GitHub Release, and merges the
release back into `dev`. Publishing the GitHub Release starts the `Publish` workflow, which publishes
that version to npm. The version comes from the tag; the release does not change the version in
`package.json`. If the `Publish` run failed or was skipped, run `Publish` from `main`: it publishes the
release at the tip of `main` unless that version is already on npm. See
[docs/ci-kit.md](docs/ci-kit.md#releasing) for the rest of the flow.

## License

MIT
