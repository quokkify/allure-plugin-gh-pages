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
const SEGMENT_PATTERN = /^[A-Za-z0-9._-]+$/;
const REPOSITORY_PATTERN = /^([A-Za-z0-9._-]+)\/([A-Za-z0-9._-]+)$/;
const HTTP_USERINFO_PATTERN = /^https?:\/\/[^/?#]*@/i;
const PR_DIR_PATTERN = /^pr-\d+$/;

function isUnset(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

function text(value: unknown, name: string): string {
  if (typeof value !== "string") throw new OptionsError(`Option "${name}" must be a string`);
  return value;
}

function str(value: unknown, name: string): string | undefined {
  return isUnset(value) ? undefined : text(value, name);
}

function normalizeDir(dir: string): string {
  let result = dir;
  while (result.startsWith("./")) result = result.slice(2);
  return result.replace(/\/+$/, "");
}

function validateDir(dir: string, rawDir: string): void {
  const invalid = (why: string) =>
    new OptionsError(`Option "dir" ${why}: ${JSON.stringify(rawDir)}`);
  for (const segment of dir.split("/")) {
    if (!SEGMENT_PATTERN.test(segment)) {
      throw invalid(
        "must be a relative path of segments made of letters, digits, '.', '_' and '-'",
      );
    }
    if (
      segment.startsWith("-") ||
      segment === "." ||
      segment === ".." ||
      segment.toLowerCase() === ".git"
    ) {
      throw invalid(`has a forbidden path segment ${JSON.stringify(segment)}`);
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

  const rawDir = text(raw.dir, "dir");
  const token = isUnset(raw.token)
    ? text(env.GITHUB_TOKEN, "GITHUB_TOKEN")
    : text(raw.token, "token");

  const dir = normalizeDir(rawDir);
  validateDir(dir, rawDir);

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
  if (owner === "." || owner === ".." || repo === "." || repo === "..") {
    throw new OptionsError(`Repository must look like "owner/repo": "${repository}"`);
  }

  const serverUrl = (str(env.GITHUB_SERVER_URL, "GITHUB_SERVER_URL") ?? DEFAULT_SERVER_URL).replace(
    /\/+$/,
    "",
  );
  const remoteUrl = str(raw.remoteUrl, "remoteUrl") ?? `${serverUrl}/${repository}.git`;
  if (remoteUrl.startsWith("-") || HTTP_USERINFO_PATTERN.test(remoteUrl)) {
    throw new OptionsError(
      `Option "remoteUrl" must not start with "-" or embed credentials in an http(s) URL`,
    );
  }
  const explicitBaseUrl = str(raw.baseUrl, "baseUrl");
  if (explicitBaseUrl !== undefined && !/^https?:\/\/[^/\s]/i.test(explicitBaseUrl)) {
    throw new OptionsError(
      `Option "baseUrl" must be an absolute http(s) URL: "${explicitBaseUrl}"`,
    );
  }
  const baseUrl = (explicitBaseUrl ?? `https://${owner}.github.io/${repo}`).replace(/\/+$/, "");

  return {
    kind: "publish",
    options: { dir, branch, keep, repository, remoteUrl, token, reportUrl: `${baseUrl}/${dir}/` },
  };
}
