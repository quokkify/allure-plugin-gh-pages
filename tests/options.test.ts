import { describe, expect, it } from "vitest";

import { OptionsError, resolveOptions } from "../src/options.js";

const env = { GITHUB_REPOSITORY: "quokkify/q4j", GITHUB_TOKEN: "t" };

describe("resolveOptions", () => {
  it("applies defaults", () => {
    expect(resolveOptions({ dir: "allure/pr-42" }, env)).toEqual({
      kind: "publish",
      options: {
        dir: "allure/pr-42",
        branch: "gh-pages",
        keep: 0,
        repository: "quokkify/q4j",
        remoteUrl: "https://github.com/quokkify/q4j.git",
        token: "t",
        reportUrl: "https://quokkify.github.io/q4j/allure/pr-42/",
      },
    });
  });

  it.each(["allure/pr-42/", "./allure/pr-42"])("normalizes %s", (dir) => {
    expect(resolveOptions({ dir }, env)).toMatchObject({ options: { dir: "allure/pr-42" } });
  });

  it("skips without dir", () => expect(resolveOptions({}, env)).toMatchObject({ kind: "skip" }));

  it("skips with empty dir", () =>
    expect(resolveOptions({ dir: "" }, env)).toMatchObject({ kind: "skip" }));

  it("skips without token and names it in the reason", () => {
    const result = resolveOptions({ dir: "a/pr-1" }, { GITHUB_REPOSITORY: "o/r" });
    expect(result).toMatchObject({ kind: "skip" });
    expect(result.kind === "skip" && result.reason).toMatch(/token/i);
  });

  it.each([42, "/abs", ".."])("skips on missing token before validating dir %j", (dir) =>
    expect(resolveOptions({ dir }, { GITHUB_REPOSITORY: "o/r" })).toMatchObject({ kind: "skip" }),
  );

  it("throws for a non-string dir when a token is present", () =>
    expect(() => resolveOptions({ dir: 42 }, env)).toThrow(OptionsError));

  it("names dir in the skip reason", () => {
    const result = resolveOptions({}, env);
    expect(result.kind === "skip" && result.reason).toMatch(/dir/);
  });

  it.each(["/abs", "..", "a/../b", "a/.git/b", ".git", "a\nb"])("rejects dir %j", (dir) =>
    expect(() => resolveOptions({ dir }, env)).toThrow(OptionsError),
  );

  it.each([".", "./", "./."])("rejects dir %j that normalizes to empty or dot", (dir) =>
    expect(() => resolveOptions({ dir }, env)).toThrow(OptionsError),
  );

  it.each(["-x", "a..b", "a@{b", "a b", "a/", "a/."])("rejects branch %j", (branch) =>
    expect(() => resolveOptions({ dir: "a/pr-1", branch }, env)).toThrow(OptionsError),
  );

  it("accepts a nested branch name", () =>
    expect(resolveOptions({ dir: "a/pr-1", branch: "docs/gh-pages.v2" }, env)).toMatchObject({
      options: { branch: "docs/gh-pages.v2" },
    }));

  it("rejects keep without pr-N basename", () =>
    expect(() => resolveOptions({ dir: "allure/main", keep: 5 }, env)).toThrow(OptionsError));

  it("accepts keep with pr-N basename", () =>
    expect(resolveOptions({ dir: "allure/pr-7", keep: 5 }, env)).toMatchObject({
      options: { keep: 5 },
    }));

  it.each([-1, 1.5, "x"])("rejects keep %j", (keep) =>
    expect(() => resolveOptions({ dir: "a/pr-1", keep }, env)).toThrow(OptionsError),
  );

  it("requires repository when publishing", () =>
    expect(() => resolveOptions({ dir: "a/pr-1" }, { GITHUB_TOKEN: "t" })).toThrow(OptionsError));

  it("strips trailing slashes from an explicit baseUrl", () => {
    const result = resolveOptions({ dir: "a/pr-1", baseUrl: "https://example.com/docs//" }, env);
    expect(result).toMatchObject({
      options: { reportUrl: "https://example.com/docs/a/pr-1/" },
    });
  });

  it("lets raw options override env for token, repository and remoteUrl", () => {
    const result = resolveOptions(
      { dir: "a/pr-1", token: "raw", repository: "o/r", remoteUrl: "https://example.com/x.git" },
      env,
    );
    expect(result).toMatchObject({
      options: {
        token: "raw",
        repository: "o/r",
        remoteUrl: "https://example.com/x.git",
        reportUrl: "https://o.github.io/r/a/pr-1/",
      },
    });
  });

  it("derives remoteUrl from GITHUB_SERVER_URL", () => {
    const result = resolveOptions(
      { dir: "a/pr-1" },
      { ...env, GITHUB_SERVER_URL: "https://ghe.example.com" },
    );
    expect(result).toMatchObject({
      options: { remoteUrl: "https://ghe.example.com/quokkify/q4j.git" },
    });
  });

  it.each([{ dir: "allure/main" }, { dir: "allure/main", keep: 0 }])("accepts %j", (raw) =>
    expect(resolveOptions(raw, env)).toMatchObject({ kind: "publish" }),
  );

  it.each(["pr-1x", "xpr-1", "pr-"])("rejects keep with dir basename %s", (name) =>
    expect(() => resolveOptions({ dir: `allure/${name}`, keep: 5 }, env)).toThrow(OptionsError),
  );

  it("skips when GITHUB_TOKEN is empty", () =>
    expect(
      resolveOptions({ dir: "a/pr-1" }, { GITHUB_REPOSITORY: "o/r", GITHUB_TOKEN: "" }),
    ).toMatchObject({ kind: "skip" }));

  it("strips a trailing slash from GITHUB_SERVER_URL", () =>
    expect(
      resolveOptions({ dir: "a/pr-1" }, { ...env, GITHUB_SERVER_URL: "https://ghe.example.com/" }),
    ).toMatchObject({ options: { remoteUrl: "https://ghe.example.com/quokkify/q4j.git" } }));

  it.each(["a b/pr-1", "a#b/pr-1", "-x/pr-1", ".GIT/x", "a//b", "a\\b", "a:b"])(
    "rejects dir %j by allow-list",
    (dir) => expect(() => resolveOptions({ dir }, env)).toThrow(OptionsError),
  );

  it("quotes the raw dir in the error", () =>
    expect(() => resolveOptions({ dir: "./a b/" }, env)).toThrow(/"\.\/a b\/"/));

  it.each(["../..", "./x", "o/..", "o", "o/r/x", "o r/x"])("rejects repository %j", (repository) =>
    expect(() => resolveOptions({ dir: "a/pr-1", repository }, env)).toThrow(OptionsError),
  );

  it.each(["https://u:p@example.com/o/r.git", "http://tok@example.com/o/r.git", "--upload-pack=x"])(
    "rejects remoteUrl %j",
    (remoteUrl) =>
      expect(() => resolveOptions({ dir: "a/pr-1", remoteUrl }, env)).toThrow(OptionsError),
  );

  it("allows a local path as remoteUrl", () =>
    expect(resolveOptions({ dir: "a/pr-1", remoteUrl: "/tmp/x/remote.git" }, env)).toMatchObject({
      options: { remoteUrl: "/tmp/x/remote.git" },
    }));

  it.each(["example.com/docs", "/docs", "ftp://example.com", "javascript:alert(1)", "https://"])(
    "rejects baseUrl %j",
    (baseUrl) =>
      expect(() => resolveOptions({ dir: "a/pr-1", baseUrl }, env)).toThrow(OptionsError),
  );

  it("throws for a non-string token when the env has none", () =>
    expect(() =>
      resolveOptions({ dir: "a/pr-1", token: 42 }, { GITHUB_REPOSITORY: "o/r" }),
    ).toThrow(OptionsError));
});
