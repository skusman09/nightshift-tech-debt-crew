import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

const CLI_PATH = resolve("src/cli.js");
const SAMPLE_TARGET = resolve("sample-target");

const CRASH_FIXER_SOURCE = `
import { appendFileSync, readFileSync, writeFileSync } from "node:fs";

const args = process.argv.slice(2);
const promptArg = args[args.indexOf("--prompt") + 1];
const promptFile = promptArg.startsWith("@") ? promptArg.slice(1) : promptArg;
const prompt = readFileSync(promptFile, "utf8");
const key = /- Key: (.+)/.exec(prompt)[1].trim();
const file = /- File: (.+):(\\d+)/.exec(prompt)[1].trim();

const invLog = process.env.INVOCATION_LOG;
const pauseFile = process.env.PAUSE_MARKER;
appendFileSync(invLog, key + "\\n", "utf8");

if (process.env.STALL_ON_SECOND === "1" && readFileSync(invLog, "utf8").trim().split(/\\r?\\n/).length === 2) {
  writeFileSync(pauseFile, key, "utf8");
  setTimeout(() => {}, 30000);
} else if (key.includes("var-declaration")) {
  const source = readFileSync(file, "utf8");
  writeFileSync(file, source.replace(/\\bvar\\s+([A-Za-z_$][\\w$]*)\\s*=/, "const $1 ="), "utf8");
} else if (key.includes("loose-equality")) {
  const source = readFileSync(file, "utf8");
  writeFileSync(file, source.replace("==", "==="), "utf8");
}
`;

function waitForFile(filePath, timeoutMs = 45000) {
  return new Promise((resolveWait, rejectWait) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (existsSync(filePath)) {
        clearInterval(timer);
        resolveWait();
      } else if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        rejectWait(new Error(`Timed out waiting for ${filePath}`));
      }
    }, 50);
  });
}

test("crash-resume does not re-execute completed issues after mid-cycle kill", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nightshift-crash-"));
  const targetCopy = join(dir, "sample-target");
  const stateDir = join(dir, "state");
  const runsDir = join(dir, "runs");
  const fixerScript = join(dir, "crash-fixer.mjs");
  const invLog = join(dir, "invocations.log");
  const pauseMarker = join(dir, "paused.txt");
  cpSync(SAMPLE_TARGET, targetCopy, { recursive: true });
  writeFileSync(fixerScript, CRASH_FIXER_SOURCE, "utf8");

  const baseEnv = {
    ...process.env,
    SONAR_TOKEN: "",
    TARGET_REPO_PATH: targetCopy,
    TARGET_TEST_CMD: "node --test",
    FIXER_COMMAND: fixerScript,
    FIXER_ENV_PASSTHROUGH: "INVOCATION_LOG,PAUSE_MARKER,STALL_ON_SECOND",
    STATE_DIR: stateDir,
    RUNS_DIR: runsDir,
    MAX_ISSUES_PER_CYCLE: "3",
    INVOCATION_LOG: invLog,
    PAUSE_MARKER: pauseMarker,
  };

  try {
    const firstProc = spawn(process.execPath, [CLI_PATH, "--once", "--fresh"], {
      env: { ...baseEnv, STALL_ON_SECOND: "1" },
      windowsHide: true,
    });
    const firstExit = new Promise((resolveExit) => {
      firstProc.on("close", (code, signal) => resolveExit({ code, signal }));
    });

    await waitForFile(pauseMarker);
    const checkpointBeforeKill = JSON.parse(
      readFileSync(join(stateDir, "checkpoint.json"), "utf8")
    );
    const firstKey = checkpointBeforeKill.cycle.queue[0].key;
    assert.equal(checkpointBeforeKill.phase, "fixing");
    assert.equal(checkpointBeforeKill.cycle.progress[`gate:${firstKey}`]?.decision, "kept");

    firstProc.kill("SIGKILL");
    await firstExit;

    const secondProc = spawn(process.execPath, [CLI_PATH, "--once"], {
      env: { ...baseEnv, STALL_ON_SECOND: "0" },
      windowsHide: true,
    });
    let stderr = "";
    secondProc.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    const secondExit = await new Promise((resolveExit) => {
      secondProc.on("close", (code) => resolveExit(code ?? -1));
    });
    assert.equal(secondExit, 0, stderr);

    const invocations = readFileSync(invLog, "utf8").trim().split(/\r?\n/);
    const firstKeyCount = invocations.filter((entry) => entry === firstKey).length;
    assert.equal(
      firstKeyCount,
      1,
      `expected completed issue ${firstKey} to run once, got invocations: ${invocations.join(", ")}`
    );

    const finalCheckpoint = JSON.parse(readFileSync(join(stateDir, "checkpoint.json"), "utf8"));
    assert.equal(finalCheckpoint.phase, "scanning");
    assert.equal(finalCheckpoint.cycles, 1);
    assert.ok(finalCheckpoint.recoveries.length >= 1);

    const log = readFileSync(join(runsDir, "night-shift.log"), "utf8");
    assert.match(log, /\[RECOVERY\] resuming shift/);
    const report = readFileSync(join(runsDir, "morning-report.md"), "utf8");
    assert.match(report, /resuming shift/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
