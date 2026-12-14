import { beforeEach, describe, expect, it, vi } from "vitest";

import { runCli, type CliDeps } from "../src/cli.js";
import { PublishError } from "../src/publish.js";

const TOKEN = "t0ken-secret";
const USAGE_HINT = '[gh-pages] Run "allure-gh-pages --help" for usage.';

let publish: ReturnType<typeof vi.fn>;
let out: string[];
let err: string[];
let deps: CliDeps;

beforeEach(() => {
  publish = vi.fn().mockResolvedValue({ changed: true, pruned: [] });
  out = [];
  err = [];
  deps = {
    env: { GITHUB_TOKEN: TOKEN, GITHUB_REPOSITORY: "o/r" },
    cwd: "/work",
    publish,
    stdout: (line) => void out.push(line),
    stderr: (line) => void err.push(line),
  };
});

describe("runCli publish", () => {
  it("publishes the resolved directory with defaults", async () => {
    const code = await runCli(["publish", "report", "--dir", "allure/pr-7"], deps);
    expect(code).toBe(0);
    expect(publish).toHaveBeenCalledWith(
      "/work/report",
      expect.objectContaining({
        dir: "allure/pr-7",
        branch: "gh-pages",
        keep: 0,
        repository: "o/r",
        token: TOKEN,
      }),
    );
    expect(out.join("\n")).toContain("allure/pr-7");
  });

  it("prints one success line", async () => {
    await runCli(["publish", "report", "--dir", "allure/pr-7"], deps);
    expect(out).toEqual(["Published /work/report to allure/pr-7 on gh-pages; pruned 0"]);
  });

  it("reports an unchanged branch without claiming a publication", async () => {
    publish.mockResolvedValue({ changed: false, pruned: [] });
    expect(await runCli(["publish", "report", "--dir", "allure/pr-7"], deps)).toBe(0);
    expect(out).toEqual(["Nothing to publish: allure/pr-7 on gh-pages is already up to date"]);
  });

  it("passes branch, keep, repository and remote-url through", async () => {
    await runCli(
      [
        "publish",
        "/abs/report",
        "--dir",
        "allure/pr-7",
        "--branch",
        "pages",
        "--keep",
        "5",
        "--repository",
        "a/b",
        "--remote-url",
        "/tmp/x.git",
      ],
      deps,
    );
    expect(publish).toHaveBeenCalledWith(
      "/abs/report",
      expect.objectContaining({
        branch: "pages",
        keep: 5,
        repository: "a/b",
        remoteUrl: "/tmp/x.git",
      }),
    );
  });

  it.each([
    [["publish", "report"], "--dir"],
    [["publish", "--dir", "allure/pr-7"], "directory"],
    [["publish", "a", "b", "--dir", "allure/pr-7"], "one directory"],
    [["publish", "report", "--dir", "allure/pr-7", "--keep", "x"], "keep"],
    [["publish", "report", "--dir", "allure/pr-7", "--keep", "-1"], "keep"],
    [["publish", "report", "--dir", "../x"], "dir"],
    [["publish", "report", "--dir", "allure/pr-7", "--token", "abc"], "token"],
    [["deploy", "report"], "publish"],
    [[], "publish"],
  ])("exits 2 without publishing for %j", async (argv, hint) => {
    expect(await runCli(argv, deps)).toBe(2);
    expect(publish).not.toHaveBeenCalled();
    expect(err).toHaveLength(2);
    expect(err[0]).toMatch(/^\[gh-pages\] /);
    expect(err[0]).toContain(hint);
    expect(err[1]).toBe(USAGE_HINT);
  });

  it("exits 2 when GITHUB_TOKEN is absent", async () => {
    const code = await runCli(["publish", "report", "--dir", "allure/pr-7"], {
      ...deps,
      env: { GITHUB_REPOSITORY: "o/r" },
    });
    expect(code).toBe(2);
    expect(publish).not.toHaveBeenCalled();
    expect(err[0]).toMatch(/^\[gh-pages\] .*GITHUB_TOKEN/);
    expect(err[1]).toBe(USAGE_HINT);
  });

  it("exits 1 and prefixes the message when publishing fails", async () => {
    publish.mockRejectedValue(new PublishError("push rejected"));
    expect(await runCli(["publish", "report", "--dir", "allure/pr-7"], deps)).toBe(1);
    expect(err.join("\n")).toMatch(/^\[gh-pages\] .*push rejected/m);
  });

  it.each([
    ["a plain Error", (m: string) => new Error(m)],
    ["a PublishError", (m: string) => new PublishError(m)],
  ])("redacts the token from %s", async (_name, make) => {
    publish.mockRejectedValue(
      make(`fatal: unable to access 'https://x-access-token:${TOKEN}@github.com/o/r.git/'`),
    );
    expect(await runCli(["publish", "report", "--dir", "allure/pr-7"], deps)).toBe(1);
    const all = [...out, ...err].join("\n");
    expect(all).not.toContain(TOKEN);
    expect(all).toContain("x-access-token:***@github.com");
  });

  it("prints usage for --help and exits 0", async () => {
    expect(await runCli(["--help"], deps)).toBe(0);
    expect(out.join("\n")).toContain("allure-gh-pages publish <directory> --dir <destination>");
  });

  it("builds the remote from GITHUB_SERVER_URL", async () => {
    await runCli(["publish", "report", "--dir", "allure/pr-7"], {
      ...deps,
      env: { ...deps.env, GITHUB_SERVER_URL: "https://ghe.example", UNRELATED: "x" },
    });
    expect(publish).toHaveBeenCalledWith(
      "/work/report",
      expect.objectContaining({ remoteUrl: "https://ghe.example/o/r.git" }),
    );
  });
});
