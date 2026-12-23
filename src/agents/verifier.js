import { spawn } from "node:child_process";
import {
  commitAll,
  diffSummary,
  discardUncommitted,
  hasCommitWithMarker,
  headCommit,
} from "../git.js";

const FORBIDDEN_DIRS = new Set(["test", "tests", "__tests__", ".github", ".circleci"]);
const FORBIDDEN_FILES = new Set([
  "package-lock.json",
  "yarn.lock",
  "pnpm-lock.yaml",
  ".gitlab-ci.yml",
  "azure-pipelines.yml",
  "Jenkinsfile",
]);
const TEST_FILE_PATTERN = /\.(test|spec)\.[cm]?js$/;
const TESTS_TIMEOUT_MS = 5 * 60 * 1000;
const TOKEN_PATTERN = /"[^"]*"|\S+/g;
const DEFAULT_TEST_CMD = "node --test";

/** Check whether a repo-relative path is protected from automated edits. */
export function isForbiddenPath(filePath) {
  const normalized = String(filePath ?? "").replaceAll("\\", "/");
  const segments = normalized.split("/").filter((segment) => segment !== "");
  const fileName = segments.at(-1) ?? "";
  if (FORBIDDEN_FILES.has(fileName) || TEST_FILE_PATTERN.test(fileName)) {
    return true;
  }
  return segments.slice(0, -1).some((segment) => FORBIDDEN_DIRS.has(segment));
}

/** Split a configured shell-style command into argv without invoking a shell. */
export function splitCommand(command) {
  return String(command).match(TOKEN_PATTERN)?.map((token) => token.replaceAll('"', "")) ?? [];
}

/**
 * Verifier Agent (checks): run the target repository's test command in the
 * crew's working tree and report whether it passed.
 */
export function runChecks({ config, workdir, logger }) {
  const [rawCommand, ...args] = splitCommand(config.target.testCmd || DEFAULT_TEST_CMD);
  const command = rawCommand === "node" ? process.execPath : rawCommand;
  logger.info("VERIFIER", `running checks: ${rawCommand} ${args.join(" ")}`);
  return new Promise((resolveRun) => {
    const child = spawn(command, args, { cwd: workdir, windowsHide: true });
    let output = "";
    let settled = false;
    const finish = (outcome) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolveRun(outcome);
    };
    const timer = setTimeout(() => child.kill("SIGKILL"), TESTS_TIMEOUT_MS);
    child.stdout.on("data", (chunk) => {
      output += chunk;
    });
    child.stderr.on("data", (chunk) => {
      output += chunk;
    });
    child.on("error", (error) => {
      finish({ passed: false, exitCode: -1, output: error.message });
    });
    child.on("close", (code) => {
      finish({ passed: code === 0, exitCode: code ?? -1, output });
    });
  });
}

/**
 * Verifier Agent (gate): the deterministic keep/discard rule. A fix is kept
 * only when it produced an allowed, small change and the tests pass; anything
 * else is reverted before the crew moves on. Idempotent: a commit that already
 * carries this issue's marker counts as kept.
 *
 * @returns {Promise<{ decision: "kept"|"discarded", reason: string, commit?: string|null }>}
 */
export async function gateFix({ issue, checks, config, workdir, logger }) {
  const marker = `night-shift-fix: ${issue.key}`;
  if (await hasCommitWithMarker(workdir, marker)) {
    return {
      decision: "kept",
      reason: "already committed by an earlier step",
      commit: await headCommit(workdir),
    };
  }
  const diff = await diffSummary(workdir);
  if (diff.filesChanged === 0) {
    return { decision: "discarded", reason: "fix produced no changes" };
  }
  const forbidden = diff.touched.filter((filePath) => isForbiddenPath(filePath));
  if (forbidden.length > 0) {
    await discardUncommitted(workdir);
    return { decision: "discarded", reason: `touched forbidden path(s): ${forbidden.join(", ")}` };
  }
  const changedLines = diff.insertions + diff.deletions;
  if (changedLines > config.fixer.maxDiffLines) {
    await discardUncommitted(workdir);
    return {
      decision: "discarded",
      reason: `diff too large (${changedLines} changed lines > ${config.fixer.maxDiffLines})`,
    };
  }
  if (!checks.passed) {
    await discardUncommitted(workdir);
    return { decision: "discarded", reason: `tests failed (exit ${checks.exitCode})` };
  }
  const commit = await commitAll(workdir, `${marker}\n\n${issue.rule}: ${issue.message}`);
  logger.info("GATE", `kept ${issue.key} as ${String(commit).slice(0, 8)}`);
  return { decision: "kept", reason: "tests passed and guardrails clean", commit };
}
