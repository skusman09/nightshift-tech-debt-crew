import { spawn } from "node:child_process";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { delimiter, extname, isAbsolute, join, resolve } from "node:path";
import { discardUncommitted, hasCommitWithMarker } from "../git.js";
import { buildFixPrompt } from "../prompts.js";

const PROMPT_SAFE_KEY = /[^A-Za-z0-9_.-]+/g;
const KILL_GRACE_MS = 5000;
const NODE_SCRIPT_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
const WINDOWS_EXE_EXTENSIONS = [".exe", ".com"];
const BASELINE_ENV_KEYS = [
  "PATH",
  "Path",
  "PATHEXT",
  "SystemRoot",
  "WINDIR",
  "COMSPEC",
  "TEMP",
  "TMP",
  "HOME",
  "USERPROFILE",
  "HOMEDRIVE",
  "HOMEPATH",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_CACHE_HOME",
  "NODE_ENV",
];

function findWindowsExecutable(command) {
  const pathValue = process.env.PATH ?? process.env.Path ?? "";
  const dirs = pathValue.split(delimiter).filter((dir) => dir !== "");
  const hasExtension = extname(command) !== "";
  const candidates = hasExtension
    ? [command]
    : WINDOWS_EXE_EXTENSIONS.map((ext) => `${command}${ext}`);

  for (const dir of dirs) {
    for (const candidate of candidates) {
      const fullPath = join(dir, candidate);
      if (existsSync(fullPath)) {
        return fullPath;
      }
    }
  }
  return command;
}

/**
 * Resolve the fixer executable and argument array without invoking a shell.
 * Node script fixtures (`.js`, `.mjs`, `.cjs`) are run directly via
 * `process.execPath` so Windows can execute them cleanly.
 */
export function resolveFixerInvocation(command, args, { rootDir = process.cwd() } = {}) {
  const extension = extname(command).toLowerCase();
  if (NODE_SCRIPT_EXTENSIONS.has(extension)) {
    const scriptPath = isAbsolute(command) ? command : resolve(rootDir, command);
    return { executable: process.execPath, args: [scriptPath, ...args] };
  }
  if (isAbsolute(command) || command.includes("/") || command.includes("\\")) {
    return { executable: resolve(rootDir, command), args };
  }
  if (process.platform === "win32") {
    return { executable: findWindowsExecutable(command), args };
  }
  return { executable: command, args };
}

function buildFixerEnv(config) {
  const env = {};
  const allowedKeys = new Set([...BASELINE_ENV_KEYS, ...(config.fixer.envPassthrough ?? [])]);
  for (const key of allowedKeys) {
    if (process.env[key] !== undefined) {
      env[key] = process.env[key];
    }
  }
  return env;
}

/**
 * Fixer Agent: hand one issue to the headless coding-agent CLI (`tirion --prompt ...`)
 * inside the crew's working tree and report how the run ended. Rolls back any
 * uncommitted partial edits if the fixer fails or times out.
 *
 * The prompt goes through a file (`--prompt @path`) so its size never runs into
 * command-line limits, and stays within the configured character budget (<3,000 tokens).
 *
 * @param {{ issue: object, config: object, workdir: string, logger: object }} input
 * @returns {Promise<{ ok: boolean, exitCode: number, timedOut: boolean, stdout: string, stderr: string }>}
 */
export async function applyFix({ issue, config, workdir, logger }) {
  mkdirSync(config.paths.prompts, { recursive: true });
  const prompt = buildFixPrompt({
    issue,
    directive: "",
    budgetChars: config.fixer.maxPromptChars,
  });
  const promptFile = join(config.paths.prompts, `${issue.key.replace(PROMPT_SAFE_KEY, "_")}.md`);
  writeFileSync(promptFile, prompt.text, "utf8");
  logger.info(
    "FIXER",
    `running ${config.fixer.command} for ${issue.key} (prompt ${prompt.text.length} chars, ~${prompt.tokens} tokens)`
  );

  const rawArgs = [
    "--prompt",
    `@${promptFile}`,
    "--prompt-permission-mode",
    config.fixer.permissionMode,
    "--timeout",
    String(config.fixer.timeoutSeconds),
  ];
  const invocation = resolveFixerInvocation(config.fixer.command, rawArgs, {
    rootDir: config.paths.rootDir,
  });

  const result = await new Promise((resolveRun) => {
    const child = spawn(invocation.executable, invocation.args, {
      cwd: workdir,
      windowsHide: true,
      env: buildFixerEnv(config),
    });
    let stdout = "";
    let stderr = "";
    let timedOut = false;
    let settled = false;

    const finish = (outcome) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      resolveRun(outcome);
    };

    const timer = setTimeout(() => {
      timedOut = true;
      child.kill("SIGKILL");
    }, config.fixer.timeoutSeconds * 1000 + KILL_GRACE_MS);

    child.stdout.on("data", (chunk) => {
      stdout += chunk;
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("error", (error) => {
      finish({ ok: false, exitCode: -1, timedOut, stdout, stderr: error.message });
    });
    child.on("close", (code) => {
      const exitCode = code ?? -1;
      finish({ ok: !timedOut && exitCode === 0, exitCode, timedOut, stdout, stderr });
    });
  });

  if (!result.ok && !(await hasCommitWithMarker(workdir, `night-shift-fix: ${issue.key}`))) {
    await discardUncommitted(workdir);
    const reason = result.timedOut
      ? `timed out after ${config.fixer.timeoutSeconds}s`
      : `exit ${result.exitCode}`;
    logger.warn("FIXER", `rolled back uncommitted edits for ${issue.key} (${reason})`);
  }
  return result;
}
