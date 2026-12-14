import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import type { PublishOptions } from "./options.js";
import { selectPruned, type PrEntry } from "./retention.js";

export class PublishError extends Error {
  constructor(message: string, options?: ErrorOptions) {
    super(message, options);
    this.name = "PublishError";
  }
}

export interface PublishResult {
  changed: boolean;
  pruned: string[];
}

const BOT_NAME = "github-actions[bot]";
const BOT_EMAIL = "41898282+github-actions[bot]@users.noreply.github.com";
const TOKEN_ENV = "ALLURE_GH_PAGES_TOKEN";
const PUSH_ATTEMPTS = 3;
const GIT_TIMEOUT_MS = 120_000;
const GIT_NETWORK_TIMEOUT_MS = 600_000;
const NETWORK_COMMANDS = new Set(["clone", "fetch", "push", "ls-remote"]);
const GIT_MAX_BUFFER = 16 * 1024 * 1024;
const MAX_DETAIL_LENGTH = 1000;
const INHERITED_ENV = [
  "PATH",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "http_proxy",
  "https_proxy",
  "all_proxy",
  "no_proxy",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "GIT_SSL_CAINFO",
  "GIT_SSL_CAPATH",
  "CURL_CA_BUNDLE",
];
// HOME and XDG_CONFIG_HOME are pointed into the temporary directory so user-level git files are not read.
const PERMISSION_DENIED = /\b403\b|permission[^\n]*denied|remote:[^\n]*denied|hook declined/i;
const ASKPASS_SCRIPT = `#!/bin/sh
case "$1" in
  *sername*) printf '%s\\n' x-access-token ;;
  *) printf '%s\\n' "$${TOKEN_ENV}" ;;
esac
`;

interface Ctx {
  env: NodeJS.ProcessEnv;
  token: string;
}

interface Outcome {
  code: number;
  stdout: string;
  stderr: string;
}

function redact(ctx: Ctx, text: string): string {
  const clean = text.split(ctx.token).join("***").trim();
  return clean.length > MAX_DETAIL_LENGTH ? `${clean.slice(0, MAX_DETAIL_LENGTH)}...` : clean;
}

export function gitTimeoutMs(command: string | undefined): number {
  return command !== undefined && NETWORK_COMMANDS.has(command)
    ? GIT_NETWORK_TIMEOUT_MS
    : GIT_TIMEOUT_MS;
}

export function gitFailureMessage(args: string[], error: Error & { killed?: boolean }): string {
  if (error.killed === true) {
    return `git ${args[0]} timed out after ${gitTimeoutMs(args[0]) / 1000} seconds`;
  }
  return `git could not be run: ${error.message}`;
}

function exec(ctx: Ctx, args: string[], cwd: string): Promise<Outcome> {
  return new Promise((resolve, reject) => {
    execFile(
      "git",
      args,
      {
        cwd,
        env: ctx.env,
        encoding: "utf8",
        timeout: gitTimeoutMs(args[0]),
        maxBuffer: GIT_MAX_BUFFER,
      },
      (error, stdout, stderr) => {
        if (!error) return resolve({ code: 0, stdout, stderr });
        const code = (error as NodeJS.ErrnoException).code;
        if (typeof code === "number") return resolve({ code, stdout, stderr });
        reject(new PublishError(redact(ctx, gitFailureMessage(args, error))));
      },
    );
  });
}

async function git(ctx: Ctx, what: string, args: string[], cwd: string): Promise<string> {
  const result = await exec(ctx, args, cwd);
  if (result.code !== 0) {
    throw new PublishError(`${what} failed: ${redact(ctx, result.stderr || result.stdout)}`);
  }
  return result.stdout;
}

function isGitName(segment: string): boolean {
  return segment.toLowerCase() === ".git";
}

async function scanSource(root: string, dir = root): Promise<number> {
  let files = 0;
  for (const entry of await fs.readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (isGitName(entry.name)) {
      throw new PublishError(`Source contains a .git entry: ${full}`);
    }
    if (entry.isDirectory()) files += await scanSource(root, full);
    else if (entry.isFile()) files += 1;
    else throw new PublishError(`Source contains a symlink or special file: ${full}`);
  }
  return files;
}

function isInside(root: string, target: string): boolean {
  const rel = path.relative(root, target);
  return rel !== "" && !rel.startsWith("..") && !path.isAbsolute(rel);
}

async function placeDirectory(repo: string, dir: string, source: string): Promise<string> {
  const segments = dir.split("/");
  const bad = segments.find((s) => s === "" || s === "." || s === ".." || isGitName(s));
  if (bad !== undefined) throw new PublishError(`Unsafe destination directory: ${dir}`);

  let current = repo;
  for (const [index, segment] of segments.entries()) {
    current = path.join(current, segment);
    const stat = await fs.lstat(current).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT") return undefined;
      throw e;
    });
    if (!stat) break;
    if (stat.isSymbolicLink()) {
      throw new PublishError(`Destination passes through a symlink in the pages branch: ${dir}`);
    }
    if (!stat.isDirectory() && index < segments.length - 1) {
      throw new PublishError(`Destination is blocked by a file in the pages branch: ${dir}`);
    }
  }

  const dest = path.resolve(repo, dir);
  if (!isInside(repo, dest)) throw new PublishError(`Destination is outside the clone: ${dir}`);
  await fs.rm(dest, { recursive: true, force: true });
  await fs.mkdir(path.dirname(dest), { recursive: true });
  const parent = await fs.realpath(path.dirname(dest));
  if (parent !== repo && !isInside(repo, parent)) {
    throw new PublishError(`Destination is outside the clone: ${dir}`);
  }
  await fs.cp(source, dest, { recursive: true });
  return dest;
}

async function ensureNojekyll(repo: string): Promise<void> {
  const file = path.join(repo, ".nojekyll");
  const stat = await fs.lstat(file).catch((e: NodeJS.ErrnoException) => {
    if (e.code === "ENOENT") return undefined;
    throw e;
  });
  if (stat?.isFile()) return;
  // A symlink or directory from the pages branch is replaced, never written through.
  if (stat) await fs.rm(file, { recursive: true, force: true });
  await fs.writeFile(file, "", { flag: "wx" });
}

async function lsRemote(
  ctx: Ctx,
  repo: string,
  url: string,
  branch: string,
): Promise<string | undefined> {
  const ref = `refs/heads/${branch}`;
  const out = await git(
    ctx,
    "Reading the remote branch",
    ["ls-remote", "--heads", "--", url, ref],
    repo,
  );
  for (const line of out.split("\n")) {
    const [sha, name] = line.split("\t");
    if (name === ref && sha) return sha;
  }
  return undefined;
}

async function prune(ctx: Ctx, repo: string, dir: string, keep: number): Promise<string[]> {
  if (keep <= 0) return [];
  const parent = path.posix.dirname(dir);
  const current = path.posix.basename(dir);
  const parentAbs = path.join(repo, parent);
  const entries: PrEntry[] = [];
  for (const entry of await fs.readdir(parentAbs, { withFileTypes: true })) {
    if (!entry.isDirectory() || isGitName(entry.name) || entry.name === current) continue;
    const rel = parent === "." ? entry.name : `${parent}/${entry.name}`;
    const stamp = await git(
      ctx,
      "Reading directory age",
      ["log", "-1", "--format=%ct", "--", rel],
      repo,
    );
    entries.push({ name: entry.name, committedAt: Number(stamp.trim()) || 0 });
  }
  const pruned = selectPruned(entries, current, keep);
  for (const name of pruned)
    await fs.rm(path.join(parentAbs, name), { recursive: true, force: true });
  return pruned;
}

async function integrate(
  ctx: Ctx,
  repo: string,
  url: string,
  branch: string,
): Promise<string | undefined> {
  const tip = await lsRemote(ctx, repo, url, branch);
  if (tip === undefined) return undefined;
  const tracking = `refs/remotes/origin/${branch}`;
  await git(
    ctx,
    "Fetching the pages branch",
    ["fetch", "--quiet", "--no-tags", "--", url, `+refs/heads/${branch}:${tracking}`],
    repo,
  );
  const fetched = (
    await git(ctx, "Reading the fetched tip", ["rev-parse", "--verify", tracking], repo)
  ).trim();
  const upToDate =
    (await exec(ctx, ["merge-base", "--is-ancestor", fetched, "HEAD"], repo)).code === 0;
  if (!upToDate) {
    const related = (await exec(ctx, ["merge-base", "HEAD", fetched], repo)).code === 0;
    const args = related
      ? ["rebase", "--quiet", fetched]
      : ["merge", "--quiet", "--no-edit", "--allow-unrelated-histories", fetched];
    const result = await exec(ctx, args, repo);
    if (result.code !== 0) {
      await exec(ctx, [related ? "rebase" : "merge", "--abort"], repo);
      throw new PublishError(
        `Unable to combine concurrent changes on ${branch} (possible content conflict): ${redact(ctx, result.stderr || result.stdout)}`,
      );
    }
  }
  return fetched;
}

async function push(ctx: Ctx, repo: string, options: PublishOptions): Promise<void> {
  const { remoteUrl, branch, dir } = options;
  let detail = "";
  for (let attempt = 1; attempt <= PUSH_ATTEMPTS; attempt++) {
    const tip = await integrate(ctx, repo, remoteUrl, branch);
    const lease = `--force-with-lease=refs/heads/${branch}:${tip ?? ""}`;
    const result = await exec(
      ctx,
      ["push", "--quiet", "--no-verify", lease, "--", remoteUrl, `HEAD:refs/heads/${branch}`],
      repo,
    );
    if (result.code === 0) return;
    detail = redact(ctx, result.stderr || result.stdout);
    if (PERMISSION_DENIED.test(detail)) {
      throw new PublishError(
        `The remote rejected the push to ${branch}. Likely causes: the token lacks the "contents: write" permission, ` +
          `or a ruleset or branch protection on ${branch} blocks the push. Git said: ${detail}`,
      );
    }
  }
  throw new PublishError(
    `Unable to publish ${dir} after ${PUSH_ATTEMPTS} lease-protected push attempts: ${detail}`,
  );
}

async function publishFrom(
  tmp: string,
  sourceDir: string,
  options: PublishOptions,
): Promise<PublishResult> {
  const askpass = path.join(tmp, "askpass.sh");
  const gitConfig = path.join(tmp, "gitconfig");
  const hooks = path.join(tmp, "hooks");
  const home = path.join(tmp, "home");
  const repo = path.join(tmp, "repo");
  await fs.writeFile(askpass, ASKPASS_SCRIPT);
  await fs.chmod(askpass, 0o700);
  await fs.writeFile(gitConfig, "");
  await fs.mkdir(hooks);
  await fs.mkdir(home);

  const env: NodeJS.ProcessEnv = {};
  for (const name of INHERITED_ENV) {
    const value = process.env[name];
    if (value !== undefined) env[name] = value;
  }
  Object.assign(env, {
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, ".config"),
    GIT_TERMINAL_PROMPT: "0",
    GIT_ASKPASS: askpass,
    GIT_CONFIG_NOSYSTEM: "1",
    GIT_CONFIG_GLOBAL: gitConfig,
    GIT_LITERAL_PATHSPECS: "1",
    GIT_ALLOW_PROTOCOL: "file:http:https",
    LC_ALL: "C",
    [TOKEN_ENV]: options.token,
  });
  const ctx: Ctx = { env, token: options.token };
  const { remoteUrl, branch, dir } = options;

  await git(
    ctx,
    "git init",
    ["init", "--quiet", "--template=", `--initial-branch=${branch}`, "--", repo],
    tmp,
  );
  for (const [key, value] of [
    ["core.hooksPath", hooks],
    ["commit.gpgsign", "false"],
    ["credential.helper", ""],
    ["user.name", BOT_NAME],
    ["user.email", BOT_EMAIL],
  ] as const) {
    await git(ctx, "git config", ["config", key, value], repo);
  }

  const remoteTip = await lsRemote(ctx, repo, remoteUrl, branch);
  if (remoteTip !== undefined) {
    const tracking = `refs/remotes/origin/${branch}`;
    await git(
      ctx,
      "Cloning the pages branch",
      ["fetch", "--quiet", "--no-tags", "--", remoteUrl, `+refs/heads/${branch}:${tracking}`],
      repo,
    );
    await git(
      ctx,
      "Checking out the pages branch",
      ["reset", "--quiet", "--hard", tracking, "--"],
      repo,
    );
  }

  const realRepo = await fs.realpath(repo);
  await placeDirectory(realRepo, dir, sourceDir);
  const pruned = await prune(ctx, realRepo, dir, options.keep);
  await ensureNojekyll(realRepo);

  await git(ctx, "git add", ["add", "--all", "--force", "--", "."], realRepo);
  if ((await exec(ctx, ["diff", "--cached", "--quiet"], realRepo)).code === 0) {
    return { changed: false, pruned: [] };
  }
  await git(
    ctx,
    "git commit",
    ["commit", "--quiet", "--no-verify", "--no-gpg-sign", "-m", `docs(pages): deploy ${dir}`],
    realRepo,
  );
  await push(ctx, realRepo, options);
  return { changed: true, pruned };
}

export async function publishDirectory(
  sourceDir: string,
  options: PublishOptions,
): Promise<PublishResult> {
  if (!options.token) throw new PublishError("A token is required to publish");
  if (!path.isAbsolute(sourceDir))
    throw new PublishError(`Source must be an absolute path: ${sourceDir}`);
  const stat = await fs.stat(sourceDir).catch(() => undefined);
  if (!stat?.isDirectory()) throw new PublishError(`Source directory does not exist: ${sourceDir}`);
  if ((await scanSource(sourceDir)) === 0)
    throw new PublishError(`Source directory is empty: ${sourceDir}`);

  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "allure-gh-pages-")));
  try {
    return await publishFrom(tmp, sourceDir, options);
  } catch (error) {
    if (error instanceof PublishError) throw error;
    const message = error instanceof Error ? error.message : String(error);
    throw new PublishError(message.split(options.token).join("***"), { cause: error });
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}
