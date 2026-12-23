import { join, resolve } from "node:path";

export const DEFAULT_MAX_PROMPT_CHARS = 11600;
export const VALID_PERMISSION_MODES = new Set([
  "auto-approve-ask",
  "allow-and-record",
  "fail-on-ask",
]);

function parsePositiveInt(raw, fallback, name) {
  if (raw === undefined || raw === null || String(raw).trim() === "") {
    return fallback;
  }
  const value = String(raw).trim();
  if (!/^\d+$/.test(value)) {
    throw new Error(`${name} must be a positive integer (got "${value}")`);
  }
  const parsed = Number.parseInt(value, 10);
  if (!Number.isSafeInteger(parsed) || parsed < 1) {
    throw new Error(`${name} must be a positive integer (got "${value}")`);
  }
  return parsed;
}

function stripTrailingSlashes(url) {
  let clean = url.trim();
  while (clean.endsWith("/")) {
    clean = clean.slice(0, -1);
  }
  return clean;
}

function parseList(raw) {
  return String(raw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry !== "");
}

function parsePermissionMode(raw) {
  const mode = String(raw ?? "").trim() || "fail-on-ask";
  if (!VALID_PERMISSION_MODES.has(mode)) {
    throw new Error(
      `FIXER_PERMISSION_MODE must be one of ${[...VALID_PERMISSION_MODES].join(", ")} (got "${mode}")`
    );
  }
  return mode;
}

/**
 * Load and validate runtime configuration from environment variables.
 *
 * @param {NodeJS.ProcessEnv} [env=process.env]
 * @param {{ rootDir?: string }} [options]
 */
export function loadConfig(env = process.env, { rootDir = process.cwd() } = {}) {
  const resolvedRoot = resolve(rootDir);
  const stateDir = resolve(resolvedRoot, env.STATE_DIR?.trim() || "state");
  const runsDir = resolve(resolvedRoot, env.RUNS_DIR?.trim() || "runs");
  const rawSonarUrl = env.SONAR_URL?.trim() || "https://sonarcloud.io";

  return {
    sonar: {
      token: env.SONAR_TOKEN?.trim() || "",
      url: stripTrailingSlashes(rawSonarUrl),
      organization: env.SONAR_ORGANIZATION?.trim() || "",
      projectKey: env.SONAR_PROJECT_KEY?.trim() || "",
      safeRulesExtra: env.SONAR_SAFE_RULES_EXTRA?.trim() || "",
    },
    target: {
      repoPath: resolve(resolvedRoot, env.TARGET_REPO_PATH?.trim() || "./sample-target"),
      testCmd: env.TARGET_TEST_CMD?.trim() || "node --test",
      baseBranch: env.BASE_BRANCH?.trim() || "main",
    },
    shift: {
      hours: parsePositiveInt(env.SHIFT_HOURS, 6, "SHIFT_HOURS"),
      cycleIntervalMinutes: parsePositiveInt(
        env.CYCLE_INTERVAL_MINUTES,
        18,
        "CYCLE_INTERVAL_MINUTES"
      ),
      maxIssuesPerCycle: parsePositiveInt(
        env.MAX_ISSUES_PER_CYCLE,
        3,
        "MAX_ISSUES_PER_CYCLE"
      ),
      maxFailedAttempts: parsePositiveInt(
        env.MAX_FAILED_ATTEMPTS,
        2,
        "MAX_FAILED_ATTEMPTS"
      ),
    },
    fixer: {
      command: env.FIXER_COMMAND?.trim() || "tirion",
      timeoutSeconds: parsePositiveInt(
        env.FIXER_TIMEOUT_SECONDS,
        600,
        "FIXER_TIMEOUT_SECONDS"
      ),
      permissionMode: parsePermissionMode(env.FIXER_PERMISSION_MODE),
      envPassthrough: parseList(env.FIXER_ENV_PASSTHROUGH),
      maxPromptChars: parsePositiveInt(
        env.MAX_PROMPT_CHARS,
        DEFAULT_MAX_PROMPT_CHARS,
        "MAX_PROMPT_CHARS"
      ),
      maxDiffLines: parsePositiveInt(env.MAX_DIFF_LINES, 200, "MAX_DIFF_LINES"),
    },
    omega: {
      liveModel: env.OMEGA_LIVE_MODEL?.trim() || "",
    },
    paths: {
      rootDir: resolvedRoot,
      stateDir,
      runsDir,
      prompts: join(runsDir, "prompts"),
      checkpointFile: join(stateDir, "checkpoint.json"),
      checkpointHistoryFile: join(stateDir, "checkpoints.jsonl"),
      memoryFile: join(stateDir, "memory.json"),
      logFile: join(runsDir, "night-shift.log"),
      morningReportFile: join(runsDir, "morning-report.md"),
    },
  };
}
