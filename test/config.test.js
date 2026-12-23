import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { DEFAULT_MAX_PROMPT_CHARS, loadConfig } from "../src/config.js";

test("loadConfig returns safe unattended defaults", () => {
  const rootDir = resolve("tmp-root");
  const config = loadConfig({}, { rootDir });
  assert.equal(config.shift.hours, 6);
  assert.equal(config.shift.cycleIntervalMinutes, 18);
  assert.equal(config.shift.maxIssuesPerCycle, 3);
  assert.equal(config.shift.maxFailedAttempts, 2);
  assert.equal(config.fixer.command, "tirion");
  assert.equal(config.fixer.permissionMode, "fail-on-ask");
  assert.equal(config.fixer.maxPromptChars, DEFAULT_MAX_PROMPT_CHARS);
  assert.ok(Math.ceil(config.fixer.maxPromptChars / 4) < 3000);
  assert.equal(config.sonar.url, "https://sonarcloud.io");
  assert.equal(config.target.repoPath, resolve(rootDir, "sample-target"));
  assert.equal(config.paths.checkpointFile, resolve(rootDir, "state", "checkpoint.json"));
  assert.equal(config.paths.logFile, resolve(rootDir, "runs", "night-shift.log"));
  assert.equal(config.paths.morningReportFile, resolve(rootDir, "runs", "morning-report.md"));
});

test("loadConfig honors overrides and trims trailing slashes", () => {
  const rootDir = resolve("tmp-root");
  const config = loadConfig(
    {
      SONAR_URL: "https://sonarcloud.io///",
      SONAR_TOKEN: "tok",
      SONAR_PROJECT_KEY: "proj",
      SHIFT_HOURS: "4",
      CYCLE_INTERVAL_MINUTES: "10",
      FIXER_COMMAND: "./test/fixtures/fake-fixer-cli.mjs",
      FIXER_PERMISSION_MODE: "auto-approve-ask",
      FIXER_ENV_PASSTHROUGH: "CUSTOM_A, CUSTOM_B ,",
      STATE_DIR: "custom-state",
      RUNS_DIR: "custom-runs",
    },
    { rootDir }
  );
  assert.equal(config.sonar.url, "https://sonarcloud.io");
  assert.equal(config.shift.hours, 4);
  assert.equal(config.shift.cycleIntervalMinutes, 10);
  assert.equal(config.fixer.permissionMode, "auto-approve-ask");
  assert.deepEqual(config.fixer.envPassthrough, ["CUSTOM_A", "CUSTOM_B"]);
  assert.equal(config.paths.stateDir, resolve(rootDir, "custom-state"));
  assert.equal(config.paths.runsDir, resolve(rootDir, "custom-runs"));
});

test("loadConfig rejects invalid integers and permission modes", () => {
  assert.throws(() => loadConfig({ SHIFT_HOURS: "0" }), /SHIFT_HOURS/);
  assert.throws(() => loadConfig({ MAX_PROMPT_CHARS: "abc" }), /MAX_PROMPT_CHARS/);
  assert.throws(
    () => loadConfig({ FIXER_PERMISSION_MODE: "yolo" }),
    /FIXER_PERMISSION_MODE/
  );
});
