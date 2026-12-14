import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PublishOptions } from "../src/options.js";
import { PublishError, gitFailureMessage, gitTimeoutMs, publishDirectory } from "../src/publish.js";

const TOKEN = "test-token-123";
const BRANCH = "gh-pages";

let root: string;
let bare: string;
let cleanEnv: NodeJS.ProcessEnv;

function git(args: string[], cwd?: string): string {
  return execFileSync("git", args, {
    cwd,
    env: cleanEnv,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function files(ref = `refs/heads/${BRANCH}`): string[] {
  return git(["--git-dir", bare, "ls-tree", "-r", "--name-only", ref]).split("\n").filter(Boolean);
}

function show(file: string): string {
  return git(["--git-dir", bare, "show", `refs/heads/${BRANCH}:${file}`]);
}

function commitCount(): number {
  return Number(git(["--git-dir", bare, "rev-list", "--count", `refs/heads/${BRANCH}`]).trim());
}

function write(base: string, tree: Record<string, string>, mode?: number): void {
  for (const [name, content] of Object.entries(tree)) {
    const file = path.join(base, name);
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, content);
    if (mode !== undefined) chmodSync(file, mode);
  }
}

function source(tree: Record<string, string>): string {
  const dir = mkdtempSync(path.join(root, "src-"));
  write(dir, tree);
  return dir;
}

function seed(tree: Record<string, string>, mode?: number): void {
  const work = mkdtempSync(path.join(root, "seed-"));
  git(["init", "--quiet", "--initial-branch=seed"], work);
  write(work, tree, mode);
  git(["add", "--all"], work);
  git(["commit", "--quiet", "-m", "seed"], work);
  git(["push", "--quiet", "--", bare, `HEAD:refs/heads/${BRANCH}`], work);
}

function opts(dir: string, extra: Partial<PublishOptions> = {}): PublishOptions {
  return {
    dir,
    branch: BRANCH,
    keep: 0,
    repository: "o/r",
    remoteUrl: bare,
    token: TOKEN,
    reportUrl: `https://example.com/${dir}/`,
    ...extra,
  };
}

async function failure(promise: Promise<unknown>): Promise<PublishError> {
  const error = await promise.then(
    () => undefined,
    (e: unknown) => e,
  );
  expect(error).toBeInstanceOf(PublishError);
  expect((error as PublishError).message).not.toContain(TOKEN);
  return error as PublishError;
}

beforeEach(() => {
  root = mkdtempSync(path.join(os.tmpdir(), "publish-test-"));
  const config = path.join(root, "gitconfig");
  writeFileSync(config, "");
  cleanEnv = {
    PATH: process.env.PATH,
    HOME: root,
    GIT_CONFIG_GLOBAL: config,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_AUTHOR_NAME: "t",
    GIT_AUTHOR_EMAIL: "t@example.com",
    GIT_COMMITTER_NAME: "t",
    GIT_COMMITTER_EMAIL: "t@example.com",
  };
  bare = path.join(root, "remote.git");
  git(["init", "--quiet", "--bare", "--initial-branch=main", bare]);
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(root, { recursive: true, force: true });
});

describe("publishDirectory", () => {
  it("creates the pages branch on the first publication", async () => {
    const src = source({ "index.html": "one", "data/a.json": "{}" });
    const result = await publishDirectory(src, opts("allure/pr-1"));
    expect(result).toEqual({ changed: true, pruned: [] });
    expect(files().sort()).toEqual([
      ".nojekyll",
      "allure/pr-1/data/a.json",
      "allure/pr-1/index.html",
    ]);
    expect(show("allure/pr-1/index.html")).toBe("one");
  });

  it("replaces the destination directory entirely", async () => {
    await publishDirectory(source({ "index.html": "one", "old.txt": "x" }), opts("allure/pr-1"));
    await publishDirectory(source({ "index.html": "two" }), opts("allure/pr-1"));
    expect(files()).toContain("allure/pr-1/index.html");
    expect(files()).not.toContain("allure/pr-1/old.txt");
    expect(show("allure/pr-1/index.html")).toBe("two");
  });

  it("leaves sibling and unrelated directories untouched", async () => {
    seed({ "allure/main/index.html": "main", "docs/readme.md": "docs" });
    await publishDirectory(source({ "index.html": "pr" }), opts("allure/pr-1"));
    expect(show("allure/main/index.html")).toBe("main");
    expect(show("docs/readme.md")).toBe("docs");
    expect(show("allure/pr-1/index.html")).toBe("pr");
  });

  it("prunes old pr-N directories when keep is set", async () => {
    const results = [];
    for (const n of [1, 2, 3]) {
      await new Promise((r) => setTimeout(r, 1100));
      results.push(
        await publishDirectory(
          source({ "i.html": String(n) }),
          opts(`allure/pr-${n}`, { keep: 2 }),
        ),
      );
    }
    expect(results[2]?.pruned).toEqual(["pr-1"]);
    expect(
      files()
        .filter((f) => f.startsWith("allure/"))
        .map((f) => f.split("/")[1]),
    ).toEqual(["pr-2", "pr-3"]);
  }, 20_000);

  it("never prunes non pr-N siblings", async () => {
    seed({ "allure/main/i.html": "m", "allure/pr-9/i.html": "9" });
    const result = await publishDirectory(
      source({ "i.html": "1" }),
      opts("allure/pr-1", { keep: 1 }),
    );
    expect(result.pruned).toEqual(["pr-9"]);
    expect(files()).toContain("allure/main/i.html");
  });

  it("returns changed: false and adds no commit when nothing changed", async () => {
    const src = source({ "index.html": "one" });
    await publishDirectory(src, opts("allure/pr-1"));
    const before = commitCount();
    expect(await publishDirectory(src, opts("allure/pr-1"))).toEqual({
      changed: false,
      pruned: [],
    });
    expect(commitCount()).toBe(before);
  });

  it("publishes two different dirs concurrently", async () => {
    const [a, b] = [source({ "i.html": "a" }), source({ "i.html": "b" })];
    await Promise.all([
      publishDirectory(a, opts("allure/pr-1")),
      publishDirectory(b, opts("allure/pr-2")),
    ]);
    expect(files()).toEqual(expect.arrayContaining(["allure/pr-1/i.html", "allure/pr-2/i.html"]));
  }, 30_000);

  it("publishes two different dirs concurrently onto an existing branch", async () => {
    seed({ "docs/x.md": "x" });
    const [a, b] = [source({ "i.html": "a" }), source({ "i.html": "b" })];
    await Promise.all([
      publishDirectory(a, opts("allure/pr-1")),
      publishDirectory(b, opts("allure/pr-2")),
    ]);
    expect(files()).toEqual(
      expect.arrayContaining(["allure/pr-1/i.html", "allure/pr-2/i.html", "docs/x.md"]),
    );
  }, 30_000);

  it("throws PublishError for a missing remote", async () => {
    const error = await failure(
      publishDirectory(
        source({ "i.html": "a" }),
        opts("a/pr-1", { remoteUrl: path.join(root, "nope.git") }),
      ),
    );
    expect(error.message).toMatch(/remote branch/i);
  });

  it("explains the missing permission when the remote rejects the push", async () => {
    const hook = path.join(bare, "hooks", "pre-receive");
    writeFileSync(hook, "#!/bin/sh\nexit 1\n");
    chmodSync(hook, 0o755);
    const error = await failure(publishDirectory(source({ "i.html": "a" }), opts("a/pr-1")));
    expect(error.message).toContain("contents: write");
    expect(error.message).toMatch(/ruleset|branch protection/i);
  });

  it("does not run hooks from the branch or from the global config", async () => {
    const marker = path.join(root, "marker");
    const hooksDir = path.join(root, "global-hooks");
    mkdirSync(hooksDir);
    for (const name of [
      "pre-commit",
      "post-commit",
      "pre-push",
      "post-checkout",
      "reference-transaction",
    ]) {
      write(hooksDir, { [name]: `#!/bin/sh\ntouch '${marker}'\n` }, 0o755);
    }
    seed(
      {
        "pre-commit": `#!/bin/sh\ntouch '${marker}'\n`,
        "hooks/pre-commit": `#!/bin/sh\ntouch '${marker}'\n`,
      },
      0o755,
    );
    vi.stubEnv("GIT_CONFIG_COUNT", "1");
    vi.stubEnv("GIT_CONFIG_KEY_0", "core.hooksPath");
    vi.stubEnv("GIT_CONFIG_VALUE_0", hooksDir);

    // control: the injected hooks really run for a plain git commit
    const scratch = mkdtempSync(path.join(root, "scratch-"));
    execFileSync("git", ["init", "--quiet"], {
      cwd: scratch,
      env: { ...cleanEnv, ...process.env, GIT_CONFIG_GLOBAL: cleanEnv.GIT_CONFIG_GLOBAL },
    });
    execFileSync("git", ["commit", "--quiet", "--allow-empty", "-m", "x"], {
      cwd: scratch,
      env: { ...cleanEnv, ...process.env, GIT_CONFIG_GLOBAL: cleanEnv.GIT_CONFIG_GLOBAL },
    });
    expect(existsSync(marker)).toBe(true);
    rmSync(marker);

    await publishDirectory(source({ "i.html": "a" }), opts("a/pr-1"));
    expect(existsSync(marker)).toBe(false);
  });

  it("commits as the github-actions bot with the deploy message", async () => {
    await publishDirectory(source({ "i.html": "a" }), opts("allure/pr-1"));
    const log = git([
      "--git-dir",
      bare,
      "log",
      "-1",
      "--format=%an <%ae>|%cn <%ce>|%s",
      `refs/heads/${BRANCH}`,
    ]).trim();
    const bot = "github-actions[bot] <41898282+github-actions[bot]@users.noreply.github.com>";
    expect(log).toBe(`${bot}|${bot}|docs(pages): deploy allure/pr-1`);
  });

  it("ignores user git config such as commit.gpgsign", async () => {
    const config = path.join(root, "hostile-config");
    writeFileSync(
      config,
      "[commit]\n\tgpgsign = true\n[gpg]\n\tprogram = /nonexistent\n[core]\n\thooksPath = /nonexistent\n",
    );
    vi.stubEnv("GIT_CONFIG_GLOBAL", config);
    vi.stubEnv("HOME", root);
    const result = await publishDirectory(source({ "i.html": "a" }), opts("a/pr-1"));
    expect(result.changed).toBe(true);
  });

  it("rejects a missing, empty or non-absolute source", async () => {
    await failure(publishDirectory(path.join(root, "missing"), opts("a/pr-1")));
    await failure(publishDirectory(source({}), opts("a/pr-1")));
    await failure(publishDirectory("relative/dir", opts("a/pr-1")));
  });

  it("rejects symlinks in the source and names the path", async () => {
    const src = source({ "i.html": "a" });
    execFileSync("ln", ["-s", "/etc", path.join(src, "link")]);
    const error = await failure(publishDirectory(src, opts("a/pr-1")));
    expect(error.message).toContain("link");
    expect(() => git(["--git-dir", bare, "rev-parse", `refs/heads/${BRANCH}`])).toThrow();
  });

  it("refuses to write through a symlink committed in the pages branch", async () => {
    const outside = path.join(root, "outside");
    mkdirSync(outside);
    const work = mkdtempSync(path.join(root, "seed-"));
    git(["init", "--quiet", "--initial-branch=seed"], work);
    execFileSync("ln", ["-s", outside, path.join(work, "allure")]);
    git(["add", "--all"], work);
    git(["commit", "--quiet", "-m", "seed"], work);
    git(["push", "--quiet", "--", bare, `HEAD:refs/heads/${BRANCH}`], work);
    await failure(publishDirectory(source({ "i.html": "a" }), opts("allure/pr-1")));
    expect(existsSync(path.join(outside, "pr-1"))).toBe(false);
  });

  it("regression guard: does not create a file outside the clone through a .nojekyll symlink in the pages branch", async () => {
    const outside = path.join(root, "outside", "created-by-plugin");
    mkdirSync(path.dirname(outside));
    const work = mkdtempSync(path.join(root, "seed-"));
    git(["init", "--quiet", "--initial-branch=seed"], work);
    symlinkSync(outside, path.join(work, ".nojekyll"));
    git(["add", "--all"], work);
    git(["commit", "--quiet", "-m", "seed"], work);
    git(["push", "--quiet", "--", bare, `HEAD:refs/heads/${BRANCH}`], work);

    await publishDirectory(source({ "i.html": "a" }), opts("allure/pr-1"));

    expect(existsSync(outside)).toBe(false);
    const entry = git(["--git-dir", bare, "ls-tree", `refs/heads/${BRANCH}`, "--", ".nojekyll"]);
    expect(entry).toMatch(/^100644 blob /);
  });

  it("regression guard: replaces a .nojekyll symlink that points at a directory", async () => {
    const outside = path.join(root, "outside-dir");
    mkdirSync(outside);
    const work = mkdtempSync(path.join(root, "seed-"));
    git(["init", "--quiet", "--initial-branch=seed"], work);
    symlinkSync(outside, path.join(work, ".nojekyll"));
    git(["add", "--all"], work);
    git(["commit", "--quiet", "-m", "seed"], work);
    git(["push", "--quiet", "--", bare, `HEAD:refs/heads/${BRANCH}`], work);

    await publishDirectory(source({ "i.html": "a" }), opts("allure/pr-1"));

    expect(readdirSync(outside)).toEqual([]);
    expect(git(["--git-dir", bare, "ls-tree", `refs/heads/${BRANCH}`, "--", ".nojekyll"])).toMatch(
      /^100644 blob /,
    );
  });

  it("does not read git files from the real HOME of the parent process", async () => {
    const outerHome = path.join(root, "outer-home");
    write(outerHome, { ".config/git/attributes": "* text\n" });
    const crlf = "a\r\nb\r\n";

    // control: the attributes file really rewrites line endings for a plain git add
    const scratch = mkdtempSync(path.join(root, "scratch-"));
    const plainEnv = { ...cleanEnv, HOME: outerHome };
    execFileSync("git", ["init", "--quiet"], { cwd: scratch, env: plainEnv });
    write(scratch, { "f.txt": crlf });
    execFileSync("git", ["add", "f.txt"], { cwd: scratch, env: plainEnv });
    const staged = execFileSync("git", ["cat-file", "blob", ":f.txt"], {
      cwd: scratch,
      env: plainEnv,
      encoding: "utf8",
    });
    expect(staged).toBe("a\nb\n");

    vi.stubEnv("HOME", outerHome);
    vi.stubEnv("XDG_CONFIG_HOME", path.join(outerHome, ".config"));
    await publishDirectory(source({ "f.txt": crlf }), opts("a/pr-1"));
    expect(show("a/pr-1/f.txt")).toBe(crlf);
  });

  it.each(["../escape", "a/../../escape", "/abs", "a/.git/x"])(
    "rejects unsafe dir %s",
    async (dir) => {
      await failure(publishDirectory(source({ "i.html": "a" }), opts(dir)));
    },
  );

  it("removes its temp directory on success and on failure", async () => {
    const tmpRoot = mkdtempSync(path.join(root, "tmp-"));
    vi.stubEnv("TMPDIR", tmpRoot);
    await publishDirectory(source({ "i.html": "a" }), opts("a/pr-1"));
    await failure(
      publishDirectory(
        source({ "i.html": "a" }),
        opts("a/pr-2", { remoteUrl: path.join(root, "nope.git") }),
      ),
    );
    expect(execFileSync("ls", [tmpRoot], { encoding: "utf8" })).toBe("");
  });

  it("redacts the token from git output", async () => {
    const hook = path.join(bare, "hooks", "pre-receive");
    writeFileSync(hook, `#!/bin/sh\necho "denied for ${TOKEN}" >&2\nexit 1\n`);
    chmodSync(hook, 0o755);
    const error = await failure(publishDirectory(source({ "i.html": "a" }), opts("a/pr-1")));
    expect(error.message).toContain("***");
  });

  it("ignores the config of the repository it runs inside", async () => {
    const scratch = mkdtempSync(path.join(root, "caller-"));
    git(["init", "--quiet"], scratch);
    git(["config", `url.${path.join(root, "missing.git")}.insteadOf`, bare], scratch);
    // control: the caller's config really breaks a plain ls-remote
    expect(() => git(["ls-remote", "--", bare], scratch)).toThrow();

    const cwd = process.cwd();
    process.chdir(scratch);
    try {
      const result = await publishDirectory(source({ "i.html": "a" }), opts("a/pr-1"));
      expect(result.changed).toBe(true);
    } finally {
      process.chdir(cwd);
    }
    expect(files()).toContain("a/pr-1/i.html");
  });
});

// A pre-receive hook in the bare remote moves the branch to a sibling commit
// (parent: the current tip) right before git updates the ref, which forces a
// lease failure at the receiving side.
function installMover(opts: { once: boolean; file: string; content: string }): string {
  const counter = path.join(root, "hook-count");
  const script = `#!/bin/sh
unset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
n=$(cat '${counter}' 2>/dev/null || echo 0)
n=$((n + 1))
echo $n > '${counter}'
${opts.once ? '[ "$n" -gt 1 ] && exit 0' : ""}
export GIT_AUTHOR_NAME=h GIT_AUTHOR_EMAIL=h@example.com GIT_COMMITTER_NAME=h GIT_COMMITTER_EMAIL=h@example.com
REF=refs/heads/${BRANCH}
tip=$(git rev-parse -q --verify $REF || true)
export GIT_INDEX_FILE="$(mktemp -u)"
[ -n "$tip" ] && git read-tree "$tip"
blob=$(printf '%s' "${opts.content}" | git hash-object -w --stdin)
git update-index --add --cacheinfo 100644,$blob,"${opts.file}"
tree=$(git write-tree)
commit=$(echo sibling | git commit-tree $tree \${tip:+-p $tip})
git update-ref $REF $commit
rm -f "$GIT_INDEX_FILE"
`;
  const hook = path.join(bare, "hooks", "pre-receive");
  writeFileSync(hook, script);
  chmodSync(hook, 0o755);
  return counter;
}

function hookRuns(counter: string): number {
  return Number(execFileSync("cat", [counter], { encoding: "utf8" }));
}

describe("publishDirectory retry path", () => {
  it("rebases onto a branch that moved during the push and succeeds", async () => {
    seed({ "docs/x.md": "x" });
    const counter = installMover({ once: true, file: "other/y.txt", content: "y" });
    const result = await publishDirectory(source({ "i.html": "a" }), opts("allure/pr-1"));
    expect(result.changed).toBe(true);
    expect(hookRuns(counter)).toBe(2);
    expect(files()).toEqual(
      expect.arrayContaining(["docs/x.md", "other/y.txt", "allure/pr-1/i.html"]),
    );
  });

  it("fails after three attempts when the branch keeps moving", async () => {
    seed({ "docs/x.md": "x" });
    const counter = installMover({ once: false, file: "other/y.txt", content: "y" });
    const error = await failure(publishDirectory(source({ "i.html": "a" }), opts("allure/pr-1")));
    expect(error.message).toMatch(/after 3 /);
    expect(hookRuns(counter)).toBe(3);
    expect(files()).not.toContain("allure/pr-1/i.html");
  });

  it("reports a conflict with a concurrent change to the same directory and pushes nothing", async () => {
    seed({ "allure/pr-1/i.html": "base" });
    installMover({ once: true, file: "allure/pr-1/i.html", content: "theirs" });
    const error = await failure(
      publishDirectory(source({ "i.html": "ours" }), opts("allure/pr-1")),
    );
    expect(error.message).toMatch(/conflict/i);
    expect(show("allure/pr-1/i.html")).toBe("theirs");
  });
});

describe("git timeouts", () => {
  it("uses the long timeout for network commands and the short one for local ones", () => {
    for (const command of ["clone", "fetch", "push", "ls-remote"]) {
      expect(gitTimeoutMs(command)).toBe(600_000);
    }
    for (const command of ["rev-parse", "add", "commit", "config", "log"]) {
      expect(gitTimeoutMs(command)).toBe(120_000);
    }
  });

  it("names the operation and the limit when git is killed by the timeout", () => {
    const killed = Object.assign(new Error("Command failed"), { killed: true });
    expect(gitFailureMessage(["fetch", "--quiet", "--", "u"], killed)).toBe(
      "git fetch timed out after 600 seconds",
    );
    expect(gitFailureMessage(["rev-parse", "--verify", "x"], killed)).toBe(
      "git rev-parse timed out after 120 seconds",
    );
  });

  it("keeps the generic message when git could not be started", () => {
    expect(gitFailureMessage(["fetch"], new Error("spawn git ENOENT"))).toBe(
      "git could not be run: spawn git ENOENT",
    );
  });
});
