import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

const ROOT = path.resolve(import.meta.dirname, "../..");
const BIN = path.join(ROOT, "dist/bin.js");
const TOKEN = "t0ken-secret";

let work: string;
let home: string;
let bare: string;
let report: string;

function git(args: string[]): Buffer {
  return execFileSync("git", args, {
    env: { PATH: process.env.PATH ?? "", HOME: home },
    stdio: ["ignore", "pipe", "pipe"],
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
    .filter(Boolean)
    .map((file) => path.relative(prefix, file))
    .sort();
}

function run(args: string[], cwd = work) {
  return spawnSync(process.execPath, [BIN, ...args], {
    cwd,
    env: {
      PATH: process.env.PATH ?? "",
      HOME: home,
      GITHUB_TOKEN: TOKEN,
      GITHUB_REPOSITORY: "o/r",
    },
    encoding: "utf8",
    timeout: 100_000,
  });
}

beforeEach(() => {
  work = mkdtempSync(path.join(os.tmpdir(), "gh-pages-cli-e2e-"));
  home = path.join(work, "home");
  mkdirSync(home);
  bare = path.join(work, "remote.git");
  git(["init", "--quiet", "--bare", bare]);
  report = path.join(work, "report");
  mkdirSync(path.join(report, "data"), { recursive: true });
  writeFileSync(path.join(report, "index.html"), "<html></html>");
  writeFileSync(path.join(report, "data", "a.json"), "{}");
});

afterEach(() => {
  rmSync(work, { recursive: true, force: true });
});

describe("allure-gh-pages publish", () => {
  it("publishes a directory with the built binary", () => {
    const otherCwd = path.join(work, "elsewhere");
    mkdirSync(otherCwd);
    const r = run(
      ["publish", path.relative(otherCwd, report), "--dir", "allure/pr-3", "--remote-url", bare],
      otherCwd,
    );
    expect(r.status, r.stderr).toBe(0);
    expect(listBranchFiles("allure/pr-3")).toEqual(["data/a.json", "index.html"]);
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
  });

  it("exits 1 without leaking the token when the remote is missing", () => {
    const r = run([
      "publish",
      report,
      "--dir",
      "allure/pr-3",
      "--remote-url",
      path.join(work, "missing.git"),
    ]);
    expect(r.status).toBe(1);
    expect(r.stderr).toContain("[gh-pages]");
    expect(r.stdout + r.stderr).not.toContain(TOKEN);
  });

  it("installs nothing but itself", () => {
    const packDir = path.join(work, "pack");
    const installDir = path.join(work, "install");
    mkdirSync(packDir);
    mkdirSync(installDir);
    const env = { PATH: process.env.PATH ?? "", HOME: home };
    const packed = execFileSync(
      "npm",
      ["pack", "--ignore-scripts", "--pack-destination", packDir],
      { cwd: ROOT, env, encoding: "utf8" },
    );
    const filename = packed.trim().split("\n").at(-1) ?? "";
    execFileSync(
      "npm",
      ["install", path.join(packDir, filename), "--ignore-scripts", "--no-audit", "--no-fund"],
      { cwd: installDir, env, stdio: "pipe" },
    );
    const modules = path.join(installDir, "node_modules");
    expect(readdirSync(modules).filter((n) => !n.startsWith("."))).toEqual(["@quokkify"]);
    expect(existsSync(path.join(modules, ".bin", "allure-gh-pages"))).toBe(true);
  });
});
