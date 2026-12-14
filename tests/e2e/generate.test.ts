import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");
const PLUGIN_ENTRY = path.join(ROOT, "dist/index.js");
const ALLURE_BIN = path.join(ROOT, "node_modules/.bin/allure");
const RESULTS = path.join(ROOT, "tests/fixtures/results");
const DUMMY_TOKEN = "dummy-token-for-e2e";

let work: string;
let bare: string;
let home: string;

function git(args: string[]): Buffer {
  return execFileSync("git", args, {
    env: { PATH: process.env.PATH ?? "", HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 256 * 1024 * 1024,
  });
}

function listBranchFiles(prefix: string): string[] {
  return git([
    "--git-dir",
    bare,
    "ls-tree",
    "-r",
    "--name-only",
    "refs/heads/gh-pages",
    "--",
    prefix,
  ])
    .toString()
    .split("\n")
    .filter(Boolean);
}

function listTree(root: string, base = root): string[] {
  return readdirSync(root, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(root, entry.name);
    return entry.isDirectory() ? listTree(full, base) : [path.relative(base, full)];
  });
}

function branchExists(): boolean {
  return git(["--git-dir", bare, "for-each-ref", "refs/heads/gh-pages"]).length > 0;
}

function writeConfig(pluginOptions: Record<string, unknown>, withReportPlugin = true): void {
  const reportPlugin = withReportPlugin ? `awesome: { options: { singleFile: false } },` : "";
  const config = `export default {
  name: "E2E report",
  output: "./out",
  plugins: {
    ${reportPlugin}
    "gh-pages": {
      import: ${JSON.stringify(PLUGIN_ENTRY)},
      options: ${JSON.stringify(pluginOptions)},
    },
  },
};
`;
  writeFileSync(path.join(work, "allurerc.mjs"), config);
}

function childEnv(withToken: boolean): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH ?? "",
    HOME: home,
    GITHUB_REPOSITORY: "owner/repo",
  };
  if (withToken) env.GITHUB_TOKEN = DUMMY_TOKEN;
  return env;
}

function generate(withToken = true) {
  return spawnSync(ALLURE_BIN, ["generate", RESULTS, "--config", "allurerc.mjs"], {
    cwd: work,
    env: childEnv(withToken),
    encoding: "utf8",
    timeout: 100_000,
  });
}

beforeEach(() => {
  work = mkdtempSync(path.join(os.tmpdir(), "gh-pages-e2e-"));
  home = path.join(work, "home");
  mkdirSync(home);
  bare = path.join(work, "remote.git");
  git(["init", "--quiet", "--bare", bare]);
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

describe("allure generate with the gh-pages plugin", () => {
  it("publishes a tree identical to the local output and exits 0", () => {
    writeConfig({ dir: "allure/pr-1", remoteUrl: bare, keep: 2 });
    const run = generate();
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toContain("[gh-pages] published https://owner.github.io/repo/allure/pr-1/");

    const output = path.join(work, "out");
    const local = listTree(output).sort();
    expect(local).toContain("index.html");
    expect(local).toContain("summary.json");

    const remote = listBranchFiles("allure/pr-1").map((f) => path.relative("allure/pr-1", f));
    expect(remote.sort()).toEqual(local);
    for (const file of local) {
      const published = git(["--git-dir", bare, "show", `refs/heads/gh-pages:allure/pr-1/${file}`]);
      expect(published.equals(readFileSync(path.join(output, file))), file).toBe(true);
    }
    expect(run.stdout + run.stderr).not.toContain(DUMMY_TOKEN);
  });

  it("skips quietly without a token, exits 0 and creates no branch", () => {
    writeConfig({ dir: "allure/pr-1", remoteUrl: bare });
    const run = generate(false);
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toMatch(/\[gh-pages\] publication skipped: no token/);
    expect(branchExists()).toBe(false);
  });

  it("exits 1 when the remote does not exist", () => {
    writeConfig({ dir: "allure/pr-1", remoteUrl: path.join(work, "missing.git") });
    const run = generate();
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("[gh-pages]");
    expect(branchExists()).toBe(false);
  });

  it("exits 1 and publishes nothing when no plugin produced a report", () => {
    writeConfig({ dir: "allure/pr-1", remoteUrl: bare }, false);
    const run = generate();
    expect(run.status, run.stdout + run.stderr).toBe(1);
    expect(run.stderr).toMatch(/\[gh-pages\] publication failed: .*output/);
    expect(branchExists()).toBe(false);
  });

  it("exits 1 for a dir that escapes the branch", () => {
    writeConfig({ dir: "../x", remoteUrl: bare });
    const run = generate();
    expect(run.status).toBe(1);
    expect(run.stderr).toMatch(/\[gh-pages\] .*"dir"/);
    expect(branchExists()).toBe(false);
  });

  it("prunes older pr-N directories when keep is set", () => {
    writeConfig({ dir: "allure/pr-1", remoteUrl: bare, keep: 1 });
    expect(generate().status).toBe(0);
    writeConfig({ dir: "allure/pr-2", remoteUrl: bare, keep: 1 });
    const second = generate();
    expect(second.status, second.stderr).toBe(0);

    const top = new Set(listBranchFiles("allure").map((f) => f.split("/")[1]));
    expect([...top]).toEqual(["pr-2"]);
  });

  it("fails with exit code 1 when the process exits before publication runs", () => {
    const script = path.join(work, "guard.mjs");
    writeFileSync(
      script,
      `import Plugin from ${JSON.stringify(PLUGIN_ENTRY)};
const plugin = new Plugin({ dir: "allure/pr-1", remoteUrl: ${JSON.stringify(bare)} });
await plugin.start({ output: ${JSON.stringify(path.join(work, "out"))} });
process.exit(0);
`,
    );
    const run = spawnSync(process.execPath, [script], {
      cwd: work,
      env: childEnv(true),
      encoding: "utf8",
    });
    expect(run.status).toBe(1);
    expect(run.stderr).toContain("exited before the report could be published");
    expect(branchExists()).toBe(false);
  });
});
