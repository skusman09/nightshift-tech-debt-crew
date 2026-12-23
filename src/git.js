import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";

const MAX_UNTRACKED_COUNT_BYTES = 512 * 1024;
const GIT_CANDIDATES =
  process.platform === "win32"
    ? [
        "C:\\Program Files\\Git\\cmd\\git.exe",
        "C:\\Program Files\\Git\\bin\\git.exe",
        "C:\\Program Files (x86)\\Git\\cmd\\git.exe",
        "C:\\Program Files (x86)\\Git\\bin\\git.exe",
      ]
    : ["/usr/bin/git", "/usr/local/bin/git", "/opt/homebrew/bin/git"];

let resolvedGitBinary;

function findGitBinary() {
  if (resolvedGitBinary) {
    return resolvedGitBinary;
  }
  for (const candidate of GIT_CANDIDATES) {
    if (existsSync(candidate)) {
      resolvedGitBinary = candidate;
      return resolvedGitBinary;
    }
  }
  throw new Error(`Unable to locate git executable in fixed system paths: ${GIT_CANDIDATES.join(", ")}`);
}

function normalizePathForCompare(pathValue) {
  const normalized = resolve(pathValue).replaceAll("\\", "/");
  return process.platform === "win32" ? normalized.toLowerCase() : normalized;
}

function normalizeRepoPath(relPath) {
  return relPath.replaceAll("\\", "/");
}

function countLines(text) {
  if (text.length === 0) {
    return 0;
  }
  const lines = text.split(/\r?\n/);
  return lines.at(-1) === "" ? lines.length - 1 : lines.length;
}

function parseIntOrZero(raw) {
  const value = Number.parseInt(raw, 10);
  return Number.isFinite(value) ? value : 0;
}

function parseNumstatOutput(output, touched, seen) {
  let insertions = 0;
  let deletions = 0;
  for (const line of output.split(/\r?\n/)) {
    if (line.trim() === "") {
      continue;
    }
    const [addedRaw, deletedRaw, ...pathParts] = line.split("\t");
    const file = normalizeRepoPath(pathParts.join("\t"));
    if (!seen.has(file)) {
      seen.add(file);
      touched.push(file);
    }
    insertions += parseIntOrZero(addedRaw);
    deletions += parseIntOrZero(deletedRaw);
  }
  return { insertions, deletions };
}

function countUntrackedFileLines(cwd, relFile) {
  try {
    const content = readFileSync(join(cwd, relFile), "utf8");
    return content.length <= MAX_UNTRACKED_COUNT_BYTES
      ? countLines(content)
      : MAX_UNTRACKED_COUNT_BYTES;
  } catch {
    return 1;
  }
}

function collectUntrackedFiles(cwd, output, touched, seen) {
  let insertions = 0;
  for (const rawFile of output.split(/\r?\n/)) {
    if (rawFile.trim() === "") {
      continue;
    }
    const file = normalizeRepoPath(rawFile);
    if (seen.has(file)) {
      continue;
    }
    seen.add(file);
    touched.push(file);
    insertions += countUntrackedFileLines(cwd, rawFile);
  }
  return insertions;
}

/**
 * Execute a git command with explicit argument arrays (never through a shell),
 * using a resolved absolute executable path from fixed system locations.
 *
 * @param {string} cwd
 * @param {string[]} args
 * @returns {Promise<{ code: number, stdout: string, stderr: string }>}
 */
export function git(cwd, args) {
  let gitBinary;
  try {
    gitBinary = findGitBinary();
  } catch (error) {
    return Promise.resolve({ code: -1, stdout: "", stderr: error.message });
  }
  return new Promise((resolveRun) => {
    const child = spawn(gitBinary, args, { cwd, windowsHide: true });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      resolveRun({ code: -1, stdout, stderr: error.message });
    });
    child.on("close", (code) => {
      resolveRun({ code: code ?? -1, stdout, stderr });
    });
  });
}

/**
 * Check whether `dir` is itself the root of a git repository (not merely a
 * subdirectory nested inside an outer repository).
 */
export async function isGitRepoRoot(dir) {
  const result = await git(dir, ["rev-parse", "--show-toplevel"]);
  if (result.code !== 0) {
    return false;
  }
  return normalizePathForCompare(result.stdout.trim()) === normalizePathForCompare(dir);
}

/** Return the current HEAD commit SHA, or `null` if the repo has no commits. */
export async function headCommit(cwd) {
  const result = await git(cwd, ["rev-parse", "HEAD"]);
  return result.code === 0 ? result.stdout.trim() : null;
}

/** Return true if any commit message contains the fixed string `marker`. */
export async function hasCommitWithMarker(cwd, marker) {
  const result = await git(cwd, [
    "log",
    "--grep",
    marker,
    "--fixed-strings",
    "-n",
    "1",
    "--format=%H",
  ]);
  return result.code === 0 && result.stdout.trim() !== "";
}

/** Switch to `branch`, creating it from the current HEAD if it does not exist. */
export async function ensureBranch(cwd, branch) {
  const exists = await git(cwd, ["show-ref", "--verify", "--quiet", `refs/heads/${branch}`]);
  const args = exists.code === 0 ? ["checkout", branch] : ["checkout", "-b", branch];
  const result = await git(cwd, args);
  if (result.code !== 0) {
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${result.stderr.trim()}`);
  }
  return branch;
}

/**
 * Summarize all uncommitted changes (tracked modifications vs HEAD plus any
 * untracked files) so the verifier gate inspects the complete diff.
 */
export async function diffSummary(cwd) {
  const touched = [];
  const seen = new Set();

  const numstat = await git(cwd, ["diff", "--numstat", "HEAD"]);
  const trackedCounts =
    numstat.code === 0
      ? parseNumstatOutput(numstat.stdout, touched, seen)
      : { insertions: 0, deletions: 0 };

  const untracked = await git(cwd, ["ls-files", "--others", "--exclude-standard"]);
  const untrackedInsertions =
    untracked.code === 0
      ? collectUntrackedFiles(cwd, untracked.stdout, touched, seen)
      : 0;

  return {
    filesChanged: touched.length,
    touched,
    insertions: trackedCounts.insertions + untrackedInsertions,
    deletions: trackedCounts.deletions,
  };
}

/** Discard all staged, unstaged, and untracked changes back to HEAD. */
export async function discardUncommitted(cwd) {
  if ((await headCommit(cwd)) !== null) {
    const reset = await git(cwd, ["reset", "--hard", "HEAD"]);
    if (reset.code !== 0) {
      throw new Error(`git reset --hard HEAD failed in ${cwd}: ${reset.stderr.trim()}`);
    }
  }
  const clean = await git(cwd, ["clean", "-fd"]);
  if (clean.code !== 0) {
    throw new Error(`git clean -fd failed in ${cwd}: ${clean.stderr.trim()}`);
  }
}

/** Stage all changes and commit locally (never pushes). Returns the new SHA. */
export async function commitAll(cwd, message) {
  const add = await git(cwd, ["add", "-A"]);
  if (add.code !== 0) {
    throw new Error(`git add -A failed in ${cwd}: ${add.stderr.trim()}`);
  }
  const commit = await git(cwd, ["commit", "--no-verify", "-m", message]);
  if (commit.code !== 0) {
    throw new Error(`git commit failed in ${cwd}: ${commit.stderr.trim()}`);
  }
  return headCommit(cwd);
}
