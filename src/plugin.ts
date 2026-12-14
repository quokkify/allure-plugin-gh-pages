import { promises as fs } from "node:fs";

import type { Plugin, PluginContext } from "@allurereport/plugin-api";

import { OptionsError, resolveOptions, type PublishOptions } from "./options.js";
import { publishDirectory } from "./publish.js";

export interface PluginLogger {
  info(message: string): void;
  error(message: string): void;
}

export interface PluginProcess {
  exitCode?: number | string | null;
  once(event: "beforeExit" | "exit", listener: () => void): unknown;
}

export interface PluginDeps {
  process?: PluginProcess;
  publish?: (sourceDir: string, options: PublishOptions) => Promise<unknown>;
  logger?: PluginLogger;
  env?: NodeJS.ProcessEnv;
}

const PREFIX = "[gh-pages]";

const consoleLogger: PluginLogger = {
  info: (message) => void process.stdout.write(`${message}\n`),
  error: (message) => void process.stderr.write(`${message}\n`),
};

type State = "idle" | "registered" | "running" | "done";

export class GhPagesPlugin implements Plugin {
  private readonly proc: PluginProcess;
  private readonly publish: NonNullable<PluginDeps["publish"]>;
  private readonly logger: PluginLogger;
  private readonly env: NodeJS.ProcessEnv;
  private started = false;
  private state: State = "idle";

  constructor(
    private readonly options: Record<string, unknown> = {},
    deps: PluginDeps = {},
  ) {
    this.proc = deps.process ?? process;
    this.publish = deps.publish ?? publishDirectory;
    this.logger = deps.logger ?? consoleLogger;
    this.env = deps.env ?? process.env;
  }

  async start(context: PluginContext): Promise<void> {
    if (context.realTime === true || this.started) return;
    this.started = true;

    let publishOptions: PublishOptions;
    try {
      const resolved = resolveOptions(this.options, this.env);
      if (resolved.kind === "skip") {
        this.logger.info(`${PREFIX} publication skipped: ${resolved.reason}`);
        return;
      }
      publishOptions = resolved.options;
    } catch (error) {
      if (!(error instanceof OptionsError)) throw error;
      this.logger.error(`${PREFIX} ${error.message}`);
      // The Allure CLI assigns process.exitCode after the run, so the failure is applied on beforeExit.
      this.proc.once("beforeExit", () => this.markFailed());
      return;
    }

    context.reportUrl = publishOptions.reportUrl;
    this.state = "registered";
    this.proc.once("beforeExit", () => void this.run(context.output, publishOptions));
    this.proc.once("exit", () => this.guard());
  }

  private async run(output: string, options: PublishOptions): Promise<void> {
    if (this.state !== "registered") return;
    this.state = "running";
    try {
      const problem = await outputProblem(output);
      if (problem !== undefined) {
        this.logger.info(`${PREFIX} publication skipped: ${problem}`);
        return;
      }
      await this.publish(output, options);
      this.logger.info(`${PREFIX} published ${options.reportUrl}`);
    } catch (error) {
      this.fail(error instanceof Error ? error.message : String(error));
    } finally {
      this.state = "done";
    }
  }

  private guard(): void {
    if (this.state === "done") return;
    this.fail(
      "the process exited before the report could be published " +
        "(most likely the Allure CLI called process.exit())",
    );
  }

  private fail(message: string): void {
    this.logger.error(`${PREFIX} ${message}`);
    this.markFailed();
  }

  private markFailed(): void {
    const code = this.proc.exitCode;
    if (code === undefined || code === null || code === 0) this.proc.exitCode = 1;
  }
}

async function outputProblem(output: string): Promise<string | undefined> {
  const stat = await fs.stat(output).catch(() => undefined);
  if (!stat) return `report output directory does not exist: ${output}`;
  if (!stat.isDirectory()) return `report output is not a directory: ${output}`;
  if ((await fs.readdir(output)).length === 0) return `report output directory is empty: ${output}`;
  return undefined;
}
