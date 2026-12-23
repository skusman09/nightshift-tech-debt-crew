import { cpSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { ensureBranch, git, isGitRepoRoot } from "../git.js";

const CREW_BRANCH_PREFIX = "night-shift/";
const DEFAULT_BASE_BRANCH = "main";
const BASELINE_MESSAGE = "baseline: sample target before the night shift";

/**
 * Prepare a working tree for a shift.
 *
 * - A plain directory (like the bundled sample target, even when nested inside
 *   another repository) is copied into `runs/target-workdir-<shiftId>`, turned
 *   into a git repository with one baseline commit, and switched onto a fresh
 *   `night-shift/<shiftId>` branch.
 * - An existing git repository root is used directly: it must have a clean
 *   tree, and the crew switches it to a new `night-shift/<shiftId>` branch.
 *
 * @param {{ target: { repoPath: string, baseBranch?: string }, paths: { runsDir: string } }} config
 * @param {string} shiftId
 * @returns {Promise<{ path: string, branch: string }>}
 */
export async function prepareWorkdir(config, shiftId) {
  mkdirSync(config.paths.runsDir, { recursive: true });
  const targetPath = config.target.repoPath;
  const branch = `${CREW_BRANCH_PREFIX}${shiftId}`;
  const baseBranch = config.target.baseBranch || DEFAULT_BASE_BRANCH;

  if (await isGitRepoRoot(targetPath)) {
    const status = await git(targetPath, ["status", "--porcelain"]);
    if (status.code !== 0 || status.stdout.trim() !== "") {
      throw new Error(
        `Target repository at ${targetPath} is dirty or unreadable; the crew refuses to start on a dirty tree.`
      );
    }
    await ensureBranch(targetPath, branch);
    return { path: targetPath, branch };
  }

  const workdir = join(config.paths.runsDir, `target-workdir-${shiftId}`);
  cpSync(targetPath, workdir, { recursive: true });
  const init = await git(workdir, ["init", "--initial-branch", baseBranch]);
  if (init.code !== 0) {
    throw new Error(`git init failed in ${workdir}: ${init.stderr.trim()}`);
  }
  const add = await git(workdir, ["add", "-A"]);
  if (add.code !== 0) {
    throw new Error(`git add -A failed in ${workdir}: ${add.stderr.trim()}`);
  }
  const commit = await git(workdir, ["commit", "--no-verify", "-m", BASELINE_MESSAGE]);
  if (commit.code !== 0) {
    throw new Error(`Baseline commit failed in ${workdir}: ${commit.stderr.trim()}`);
  }
  await ensureBranch(workdir, branch);
  return { path: workdir, branch };
}
