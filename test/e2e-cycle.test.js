import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { git } from "../src/git.js";

const CLI_PATH = resolve("src/cli.js");
const SAMPLE_TARGET = resolve("sample-target");
const FAKE_FIXER = resolve("test/fixtures/fake-fixer-cli.mjs");

function runCli(env) {
  return new Promise((resolveRun) => {
    const child = spawn(process.execPath, [CLI_PATH, "--once", "--fresh"], {
      env: { ...process.env, ...env },
      windowsHide: true,
    });
    let stderr = "";
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
    child.on("close", (code) => {
      resolveRun({ code: code ?? -1, stderr });
    });
  });
}

test("end-to-end keyless cycle fixes sample-target and writes log and report", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nightshift-e2e-"));
  const targetCopy = join(dir, "sample-target");
  const stateDir = join(dir, "state");
  const runsDir = join(dir, "runs");
  cpSync(SAMPLE_TARGET, targetCopy, { recursive: true });

  try {
    const result = await runCli({
      SONAR_TOKEN: "",
      TARGET_REPO_PATH: targetCopy,
      TARGET_TEST_CMD: "node --test",
      FIXER_COMMAND: FAKE_FIXER,
      STATE_DIR: stateDir,
      RUNS_DIR: runsDir,
      MAX_ISSUES_PER_CYCLE: "3",
    });
    assert.equal(result.code, 0, result.stderr);

    const checkpoint = JSON.parse(readFileSync(join(stateDir, "checkpoint.json"), "utf8"));
    assert.equal(checkpoint.phase, "scanning");
    assert.equal(checkpoint.cycle, null);
    assert.equal(checkpoint.cycles, 1);
    assert.ok(checkpoint.fixed.length >= 1, "expected at least one verified fix");
    assert.match(checkpoint.branch, /^night-shift\//);

    const fixedCalc = readFileSync(join(checkpoint.workdir, "calc.js"), "utf8");
    assert.doesNotMatch(fixedCalc, /\bvar\s+unusedValue\b/);
    assert.match(fixedCalc, /\bconst\s+unusedValue\s*=\s*42/);

    const branch = await git(checkpoint.workdir, ["rev-parse", "--abbrev-ref", "HEAD"]);
    assert.equal(branch.stdout.trim(), checkpoint.branch);

    const logFile = join(runsDir, "night-shift.log");
    const reportFile = join(runsDir, "morning-report.md");
    assert.equal(existsSync(logFile), true);
    assert.equal(existsSync(reportFile), true);

    const log = readFileSync(logFile, "utf8");
    assert.match(log, /\[INFO\] \[SCAN\]/);
    assert.match(log, /\[HANDOFF\] scanner -> fixer:/);
    assert.match(log, /\[HANDOFF\] fixer -> verifier:/);
    assert.match(log, /\[INFO\] \[REPORT\]/);

    const report = readFileSync(reportFile, "utf8");
    assert.match(report, /## Fixed tonight/);
    assert.match(report, /local:var-declaration:calc\.js:9/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
