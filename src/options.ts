export interface PublishOptions {
  dir: string;
  branch: string;
  keep: number;
  repository: string;
  remoteUrl: string;
  token: string;
  reportUrl: string;
}

export type Resolved =
  { kind: "publish"; options: PublishOptions } | { kind: "skip"; reason: string };

export class OptionsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OptionsError";
  }
}

const DEFAULT_BRANCH = "gh-pages";
const DEFAULT_SERVER_URL = "https://github.com";
const BRANCH_PATTERN = /^[A-Za-z0-9._/-]+$/;
const REPOSITORY_PATTERN = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/;
const PR_DIR_PATTERN = /^pr-\d+$/;

function isUnset(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

function str(value: unknown, name: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string") throw new OptionsError(`Option "${name}" must be a string`);
  return value;
}

function normalizeDir(dir: string): string {
  let result = dir;
  while (result.startsWith("./")) result = result.slice(2);
  return result.replace(/\/+$/, "");
}

function validateDir(dir: string): void {
  if (/[\u0000-\u001f\u007f\\]/.test(dir)) {
    throw new OptionsError(`Option "dir" contains control or backslash characters`);
  }
  if (dir.startsWith("/")) throw new OptionsError(`Option "dir" must be relative: "${dir}"`);
  for (const segment of dir.split("/")) {
    if (segment === "" || segment === "." || segment === ".." || segment.toLowerCase() === ".git") {
      throw new OptionsError(`Option "dir" has an invalid path segment "${segment}": "${dir}"`);
    }
  }
}

function validateBranch(branch: string): void {
  if (
    !BRANCH_PATTERN.test(branch) ||
    branch.startsWith("-") ||
    branch.endsWith("/") ||
    branch.endsWith("/.") ||
    branch.includes("..") ||
    branch.includes("@{")
  ) {
    throw new OptionsError(`Option "branch" is not a valid branch name: "${branch}"`);
  }
}

function parseKeep(value: unknown): number {
  if (value === undefined) return 0;
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0) {
    throw new OptionsError(`Option "keep" must be a non-negative integer`);
  }
  return value;
}

export function resolveOptions(raw: Record<string, unknown>, env: NodeJS.ProcessEnv): Resolved {
  if (isUnset(raw.dir)) return { kind: "skip", reason: 'option "dir" is not set' };
  if (isUnset(raw.token) && isUnset(env.GITHUB_TOKEN)) {
    return { kind: "skip", reason: "no token: set the token option or GITHUB_TOKEN" };
  }

  const rawDir = str(raw.dir, "dir");
  const token = str(raw.token, "token") ?? str(env.GITHUB_TOKEN, "GITHUB_TOKEN");
  if (rawDir === undefined || token === undefined) {
    throw new OptionsError("Unreachable: dir and token were checked as set");
  }

  const dir = normalizeDir(rawDir);
  validateDir(dir);

  const branch = str(raw.branch, "branch") ?? DEFAULT_BRANCH;
  validateBranch(branch);

  const keep = parseKeep(raw.keep);
  if (keep > 0) {
    const basename = dir.slice(dir.lastIndexOf("/") + 1);
    if (!PR_DIR_PATTERN.test(basename)) {
      throw new OptionsError(
        `Option "keep" requires the last segment of "dir" to be pr-N: "${dir}"`,
      );
    }
  }

  const repository =
    str(raw.repository, "repository") ?? str(env.GITHUB_REPOSITORY, "GITHUB_REPOSITORY");
  if (repository === undefined) {
    throw new OptionsError(`Repository is unknown: set the repository option or GITHUB_REPOSITORY`);
  }
  const match = REPOSITORY_PATTERN.exec(repository);
  if (!match) throw new OptionsError(`Repository must look like "owner/repo": "${repository}"`);
  const [, owner, repo] = match;

  const serverUrl = (str(env.GITHUB_SERVER_URL, "GITHUB_SERVER_URL") ?? DEFAULT_SERVER_URL).replace(
    /\/+$/,
    "",
  );
  const remoteUrl = str(raw.remoteUrl, "remoteUrl") ?? `${serverUrl}/${repository}.git`;
  const baseUrl = (str(raw.baseUrl, "baseUrl") ?? `https://${owner}.github.io/${repo}`).replace(
    /\/+$/,
    "",
  );

  return {
    kind: "publish",
    options: { dir, branch, keep, repository, remoteUrl, token, reportUrl: `${baseUrl}/${dir}/` },
  };
}
