import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { PluginContext } from "@allurereport/plugin-api";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { PublishOptions } from "../src/options.js";
import { GhPagesPlugin, type PluginDeps } from "../src/plugin.js";
import { PublishError } from "../src/publish.js";

const RAW = { dir: "allure/pr-1", token: "secret-token", repository: "owner/repo" };
const REPORT_URL = "https://owner.github.io/repo/allure/pr-1/";

let tmp: string;
let output: string;

type Handler = () => void;

function fakeProcess(exitCode?: number) {
  const handlers: Record<string, Handler[]> = {};
  return {
    exitCode: exitCode as number | undefined,
    once: vi.fn((event: string, handler: Handler) => {
      (handlers[event] ??= []).push(handler);
    }),
    count: (event: string) => handlers[event]?.length ?? 0,
    emit: (event: string) => {
      for (const handler of handlers[event]?.splice(0) ?? []) handler();
    },
  };
}

function setup(overrides: Partial<PluginDeps> = {}, raw: Record<string, unknown> = RAW) {
  const proc = fakeProcess();
  const info: string[] = [];
  const error: string[] = [];
  const publish = vi.fn(async (_dir: string, _options: PublishOptions) => ({
    changed: true,
    pruned: [],
  }));
  const plugin = new GhPagesPlugin(raw, {
    process: proc,
    publish,
    logger: { info: (m) => info.push(m), error: (m) => error.push(m) },
    env: {},
    ...overrides,
  });
  return { proc, info, error, publish, plugin };
}

function context(extra: Partial<PluginContext> = {}): PluginContext {
  return { output, ...extra } as PluginContext;
}

async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 20));
}

beforeEach(() => {
  tmp = mkdtempSync(path.join(os.tmpdir(), "gh-pages-plugin-"));
  output = path.join(tmp, "out");
  mkdirSync(output);
  writeFileSync(path.join(output, "index.html"), "<html></html>");
});

afterEach(() => {
  rmSync(tmp, { recursive: true, force: true });
});

describe("GhPagesPlugin.start", () => {
  it("sets reportUrl and registers one beforeExit handler when publishing is requested", async () => {
    const { plugin, proc } = setup();
    const ctx = context();
    await plugin.start(ctx);
    expect(ctx.reportUrl).toBe(REPORT_URL);
    expect(proc.count("beforeExit")).toBe(1);
  });

  it("registers once and publishes once when start is called twice", async () => {
    const { plugin, proc, publish } = setup();
    await plugin.start(context());
    await plugin.start(context());
    expect(proc.count("beforeExit")).toBe(1);
    proc.emit("beforeExit");
    await settle();
    proc.emit("beforeExit");
    await settle();
    expect(publish).toHaveBeenCalledTimes(1);
  });

  it("does nothing at all in real-time mode", async () => {
    const { plugin, proc, info, error } = setup();
    const ctx = context({ realTime: true, reportUrl: "kept" });
    await plugin.start(ctx);
    expect(ctx.reportUrl).toBe("kept");
    expect(proc.once).not.toHaveBeenCalled();
    expect(info).toEqual([]);
    expect(error).toEqual([]);
  });

  it("logs one line with the reason and registers nothing when publishing is not requested", async () => {
    const { plugin, proc, info } = setup({}, {});
    const ctx = context();
    await plugin.start(ctx);
    await plugin.start(ctx);
    expect(info).toHaveLength(1);
    expect(info[0]).toMatch(/^\[gh-pages\] .*"dir" is not set/);
    expect(proc.once).not.toHaveBeenCalled();
    expect(ctx.reportUrl).toBeUndefined();
  });

  it("reports an options error on stderr and sets exit code 1 on beforeExit", async () => {
    const { plugin, proc, error, publish } = setup({}, { ...RAW, dir: "../x" });
    await plugin.start(context());
    expect(error).toHaveLength(1);
    expect(error[0]).toMatch(/^\[gh-pages\] .*"dir"/);
    // The Allure CLI overwrites process.exitCode after the run, so it is set on beforeExit.
    expect(proc.exitCode).toBeUndefined();
    proc.emit("beforeExit");
    expect(proc.exitCode).toBe(1);
    expect(publish).not.toHaveBeenCalled();
  });

  it("keeps an existing non-zero exit code on an options error", async () => {
    const { plugin, proc } = setup({}, { ...RAW, dir: "../x" });
    proc.exitCode = 3;
    await plugin.start(context());
    proc.emit("beforeExit");
    expect(proc.exitCode).toBe(3);
  });
});

describe("GhPagesPlugin beforeExit", () => {
  it("publishes the output directory and logs the report URL on success", async () => {
    const { plugin, proc, publish, info } = setup();
    await plugin.start(context());
    proc.emit("beforeExit");
    await settle();
    expect(publish).toHaveBeenCalledWith(output, expect.objectContaining({ dir: "allure/pr-1" }));
    expect(info).toHaveLength(1);
    expect(info[0]).toBe(`[gh-pages] published ${REPORT_URL}`);
    expect(proc.exitCode).toBeUndefined();
  });

  it("sets exit code 1 when publication fails", async () => {
    const publish = vi.fn(async () => {
      throw new PublishError("push refused");
    });
    const { plugin, proc, error } = setup({ publish });
    await plugin.start(context());
    proc.emit("beforeExit");
    await settle();
    expect(proc.exitCode).toBe(1);
    expect(error.join("\n")).toContain("push refused");
  });

  it("leaves a non-zero exit code untouched on success and on failure", async () => {
    const ok = setup();
    ok.proc.exitCode = 3;
    await ok.plugin.start(context());
    ok.proc.emit("beforeExit");
    await settle();
    expect(ok.proc.exitCode).toBe(3);

    const failing = setup({
      publish: vi.fn(async () => {
        throw new PublishError("nope");
      }),
    });
    failing.proc.exitCode = 3;
    await failing.plugin.start(context());
    failing.proc.emit("beforeExit");
    await settle();
    expect(failing.proc.exitCode).toBe(3);
  });

  const outputCases: [string, () => void][] = [
    ["missing", () => rmSync(output, { recursive: true })],
    ["empty", () => rmSync(path.join(output, "index.html"))],
    ["not a directory", () => (rmSync(output, { recursive: true }), writeFileSync(output, "x"))],
    [
      "without any index.html",
      () => renameSync(path.join(output, "index.html"), path.join(output, "other.html")),
    ],
    [
      "without index.html in a nested subdirectory only",
      () => {
        rmSync(path.join(output, "index.html"));
        mkdirSync(path.join(output, "a", "b"), { recursive: true });
        writeFileSync(path.join(output, "a", "b", "index.html"), "x");
      },
    ],
  ];

  it.each(outputCases)(
    "fails with exit code 1 and one error line when the output directory is %s and the code is 0",
    async (_name, arrange) => {
      const { plugin, proc, publish, info, error } = setup();
      proc.exitCode = 0;
      await plugin.start(context());
      arrange();
      proc.emit("beforeExit");
      await settle();
      proc.emit("exit");
      expect(publish).not.toHaveBeenCalled();
      expect(error).toHaveLength(1);
      expect(error[0]).toMatch(/^\[gh-pages\] .*output/);
      expect(info).toEqual([]);
      expect(proc.exitCode).toBe(1);
    },
  );

  it.each(outputCases)(
    "only logs one informational line and keeps a non-zero exit code when the output directory is %s",
    async (_name, arrange) => {
      const { plugin, proc, publish, info, error } = setup();
      proc.exitCode = 3;
      await plugin.start(context());
      arrange();
      proc.emit("beforeExit");
      await settle();
      proc.emit("exit");
      expect(publish).not.toHaveBeenCalled();
      expect(info).toHaveLength(1);
      expect(info[0]).toMatch(/^\[gh-pages\] .*output/);
      expect(error).toEqual([]);
      expect(proc.exitCode).toBe(3);
    },
  );

  it("fails with exit code 1 when the exit code is undefined and the output is missing", async () => {
    const { plugin, proc, publish } = setup();
    await plugin.start(context());
    rmSync(output, { recursive: true });
    proc.emit("beforeExit");
    await settle();
    expect(publish).not.toHaveBeenCalled();
    expect(proc.exitCode).toBe(1);
  });

  it("publishes when index.html is only in an immediate subdirectory", async () => {
    const { plugin, proc, publish, error } = setup();
    await plugin.start(context());
    rmSync(path.join(output, "index.html"));
    mkdirSync(path.join(output, "awesome"));
    writeFileSync(path.join(output, "awesome", "index.html"), "x");
    proc.emit("beforeExit");
    await settle();
    expect(publish).toHaveBeenCalledTimes(1);
    expect(error).toEqual([]);
    expect(proc.exitCode).toBeUndefined();
  });
});

describe("GhPagesPlugin exit guard", () => {
  it("fails the process when it exits before publication started", async () => {
    const { plugin, proc, error } = setup();
    await plugin.start(context());
    proc.emit("exit");
    expect(proc.exitCode).toBe(1);
    expect(error).toHaveLength(1);
    expect(error[0]).toMatch(/exited before the report could be published/);
  });

  it("fails the process when it exits while publication is in flight", async () => {
    const publish = vi.fn(() => new Promise<never>(() => undefined));
    const { plugin, proc, error } = setup({ publish });
    await plugin.start(context());
    proc.emit("beforeExit");
    await settle();
    proc.emit("exit");
    expect(proc.exitCode).toBe(1);
    expect(error[0]).toMatch(/exited before the report could be published/);
  });

  it("does nothing once publication has completed", async () => {
    const { plugin, proc, error } = setup();
    await plugin.start(context());
    proc.emit("beforeExit");
    await settle();
    proc.emit("exit");
    expect(proc.exitCode).toBeUndefined();
    expect(error).toEqual([]);
  });

  it("does not overwrite a non-zero exit code", async () => {
    const { plugin, proc, error } = setup();
    proc.exitCode = 4;
    await plugin.start(context());
    proc.emit("exit");
    expect(proc.exitCode).toBe(4);
    expect(error).toHaveLength(1);
  });
});
