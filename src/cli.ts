import path from "node:path";
import { parseArgs } from "node:util";

import { OptionsError, resolveOptions } from "./options.js";
import { publishDirectory, PublishError } from "./publish.js";

export interface CliDeps {
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  publish?: typeof publishDirectory;
  stdout?: (line: string) => void;
  stderr?: (line: string) => void;
}

const PREFIX = "[gh-pages]";
const EXIT_OK = 0;
const EXIT_PUBLISH_FAILED = 1;
const EXIT_USAGE = 2;
const ENV_NAMES = ["GITHUB_TOKEN", "GITHUB_REPOSITORY", "GITHUB_SERVER_URL"] as const;

const USAGE_HINT = 'Run "allure-gh-pages --help" for usage.';

const USAGE = `Usage: allure-gh-pages publish <directory> --dir <destination> [options]

Publishes <directory> to <destination> on a GitHub Pages branch.

Options:
  --dir <destination>     Destination directory in the branch, for example allure/pr-42 (required)
  --branch <name>         Pages branch (default: gh-pages)
  --keep <n>              Keep n pr-N directories next to the destination; 0 disables cleanup (default: 0)
  --repository <o/r>      Repository to push to (default: $GITHUB_REPOSITORY)
  --remote-url <url>      Remote to push to (default: $GITHUB_SERVER_URL/<repository>.git)
  --help                  Show this help

The token is read from GITHUB_TOKEN.

Exit codes: 0 published, 1 publication failed, 2 invalid arguments or missing token or destination.`;

export async function runCli(argv: string[], deps: CliDeps = {}): Promise<number> {
  const stdout = deps.stdout ?? ((line: string) => void process.stdout.write(`${line}\n`));
  const stderr = deps.stderr ?? ((line: string) => void process.stderr.write(`${line}\n`));
  const fail = (code: number, message: string): number => {
    for (const line of message.split("\n")) stderr(`${PREFIX} ${line}`);
    return code;
  };
  const usageError = (message: string): number => {
    return fail(EXIT_USAGE, `${message}\n${USAGE_HINT}`);
  };

  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      strict: true,
      options: {
        dir: { type: "string" },
        branch: { type: "string" },
        keep: { type: "string" },
        repository: { type: "string" },
        "remote-url": { type: "string" },
        help: { type: "boolean" },
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return usageError(message.split("\n")[0] ?? message);
  }

  const { values, positionals } = parsed;
  if (values.help) {
    stdout(USAGE);
    return EXIT_OK;
  }
  const [command, ...rest] = positionals;
  if (command !== "publish") {
    return usageError(`Expected the "publish" command, got ${JSON.stringify(command ?? "")}`);
  }
  if (rest.length === 0) return usageError("Expected a report directory to publish");
  if (rest.length > 1) return usageError("Expected exactly one directory to publish");
  const [source] = rest as [string];

  const sourceEnv = deps.env ?? process.env;
  const env: NodeJS.ProcessEnv = {};
  for (const name of ENV_NAMES) env[name] = sourceEnv[name];

  const keep =
    values.keep !== undefined && /^\d+$/.test(values.keep) ? Number(values.keep) : values.keep;

  let resolved;
  try {
    resolved = resolveOptions(
      {
        dir: values.dir,
        branch: values.branch,
        keep,
        repository: values.repository,
        remoteUrl: values["remote-url"],
      },
      env,
    );
  } catch (error) {
    if (error instanceof OptionsError) return usageError(error.message);
    throw error;
  }
  if (resolved.kind === "skip") {
    return usageError(
      values.dir === undefined || values.dir === ""
        ? "The destination is not set: pass --dir <destination>"
        : "No token: set the GITHUB_TOKEN environment variable",
    );
  }

  const sourceDir = path.resolve(deps.cwd ?? process.cwd(), source);
  const publish = deps.publish ?? publishDirectory;
  const { options } = resolved;
  try {
    const result = await publish(sourceDir, options);
    if (!result.changed) {
      stdout(`Nothing to publish: ${options.dir} on ${options.branch} is already up to date`);
      return EXIT_OK;
    }
    stdout(
      `Published ${sourceDir} to ${options.dir} on ${options.branch}; pruned ${result.pruned.length}`,
    );
    return EXIT_OK;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const label = error instanceof PublishError ? message : `Publication failed: ${message}`;
    return fail(EXIT_PUBLISH_FAILED, label.split(options.token).join("***"));
  }
}
