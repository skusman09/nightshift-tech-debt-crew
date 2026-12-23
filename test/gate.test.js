import test from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gateFix, isForbiddenPath, splitCommand } from "../src/agents/verifier.js";
import { git, headCommit } from "../src/git.js";
import { createLogger } from "../src/logger.js";

const issue = {
  key: "local:var-declaration:app.js:1",
  rule: "local:var-declaration",
  file: "app.js",
  line: 1,
  message: "Replace var with const.",
};

async function initTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "nightshift-gate-"));
  await git(dir, ["init", "--initial-branch", "main"]);
  await git(dir, ["config", "core.autocrlf", "false"]);
  writeFileSync(join(dir, "app.js"), "var value = 1;\n", "utf8");
  mkdirSync(join(dir, "test"), { recursive: true });
  writeFileSync(join(dir, "test", "app.test.js"), "// test\n", "utf8");
  await git(dir, ["add", "-A"]);
  await git(dir, ["commit", "--no-verify", "-m", "baseline"]);
  return dir;
}

const silentLogger = createLogger({ mirror: false });
const baseConfig = { fixer: { maxDiffLines: 10 } };

test("isForbiddenPath blocks tests, lockfiles, and CI configs", () => {
  assert.equal(isForbiddenPath("test/a.test.js"), true);
  assert.equal(isForbiddenPath("src\\__tests__\\x.js"), true);
  assert.equal(isForbiddenPath("src/util.spec.mjs"), true);
  assert.equal(isForbiddenPath("package-lock.json"), true);
  assert.equal(isForbiddenPath("yarn.lock"), true);
  assert.equal(isForbiddenPath("pnpm-lock.yaml"), true);
  assert.equal(isForbiddenPath(".github/workflows/ci.yml"), true);
  assert.equal(isForbiddenPath(".gitlab-ci.yml"), true);
  assert.equal(isForbiddenPath("src/calc.js"), false);
});

test("splitCommand parses quoted arguments without a shell", () => {
  assert.deepEqual(splitCommand('node --test "test/my file.test.js"'), [
    "node",
    "--test",
    "test/my file.test.js",
  ]);
});

test("gateFix discards empty diffs", async () => {
  const dir = await initTempRepo();
  try {
    const decision = await gateFix({
      issue,
      checks: { passed: true, exitCode: 0 },
      config: baseConfig,
      workdir: dir,
      logger: silentLogger,
    });
    assert.equal(decision.decision, "discarded");
    assert.match(decision.reason, /no changes/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gateFix discards and reverts forbidden path edits", async () => {
  const dir = await initTempRepo();
  try {
    writeFileSync(join(dir, "test", "app.test.js"), "// tampered\n", "utf8");
    const decision = await gateFix({
      issue,
      checks: { passed: true, exitCode: 0 },
      config: baseConfig,
      workdir: dir,
      logger: silentLogger,
    });
    assert.equal(decision.decision, "discarded");
    assert.match(decision.reason, /forbidden/);
    assert.equal(readFileSync(join(dir, "test", "app.test.js"), "utf8"), "// test\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gateFix discards oversized diffs and untracked forbidden files", async () => {
  const dir = await initTempRepo();
  try {
    writeFileSync(join(dir, "app.js"), `${"const x = 1;\n".repeat(20)}`, "utf8");
    const oversized = await gateFix({
      issue,
      checks: { passed: true, exitCode: 0 },
      config: baseConfig,
      workdir: dir,
      logger: silentLogger,
    });
    assert.equal(oversized.decision, "discarded");
    assert.match(oversized.reason, /diff too large/);
    assert.equal(readFileSync(join(dir, "app.js"), "utf8"), "var value = 1;\n");

    writeFileSync(join(dir, "package-lock.json"), "{}\n", "utf8");
    const lockfile = await gateFix({
      issue,
      checks: { passed: true, exitCode: 0 },
      config: baseConfig,
      workdir: dir,
      logger: silentLogger,
    });
    assert.equal(lockfile.decision, "discarded");
    assert.match(lockfile.reason, /package-lock\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gateFix discards failing tests and reverts tree", async () => {
  const dir = await initTempRepo();
  try {
    writeFileSync(join(dir, "app.js"), "const value = 1;\n", "utf8");
    const decision = await gateFix({
      issue,
      checks: { passed: false, exitCode: 1 },
      config: baseConfig,
      workdir: dir,
      logger: silentLogger,
    });
    assert.equal(decision.decision, "discarded");
    assert.match(decision.reason, /tests failed/);
    assert.equal(readFileSync(join(dir, "app.js"), "utf8"), "var value = 1;\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("gateFix commits valid small fix and is idempotent on replay", async () => {
  const dir = await initTempRepo();
  try {
    writeFileSync(join(dir, "app.js"), "const value = 1;\n", "utf8");
    const first = await gateFix({
      issue,
      checks: { passed: true, exitCode: 0 },
      config: baseConfig,
      workdir: dir,
      logger: silentLogger,
    });
    assert.equal(first.decision, "kept");
    assert.equal(first.commit, await headCommit(dir));

    const replay = await gateFix({
      issue,
      checks: { passed: false, exitCode: 1 },
      config: baseConfig,
      workdir: dir,
      logger: silentLogger,
    });
    assert.equal(replay.decision, "kept");
    assert.equal(replay.commit, first.commit);
    assert.match(replay.reason, /already committed/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
