import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createStateStore } from "../src/state.js";

function withTempDir(fn) {
  const dir = mkdtempSync(join(tmpdir(), "nightshift-state-"));
  try {
    fn(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test("write and read round-trip leaves no temp files", () => {
  withTempDir((dir) => {
    const file = join(dir, "checkpoint.json");
    const store = createStateStore({ file });
    store.write({ version: 1, shiftId: "s1", phase: "scanning" });
    const reopened = createStateStore({ file });
    const { state, recovery } = reopened.read();
    assert.equal(recovery, null);
    assert.equal(state.shiftId, "s1");
    assert.equal(state.phase, "scanning");
    assert.deepEqual(readdirSync(dir), ["checkpoint.json"]);
  });
});

test("mutate updates atomically", () => {
  withTempDir((dir) => {
    const file = join(dir, "checkpoint.json");
    const store = createStateStore({ file });
    store.write({ version: 1, count: 1 });
    const next = store.mutate((state) => ({ ...state, count: state.count + 1 }));
    assert.equal(next.count, 2);
    assert.equal(createStateStore({ file }).read().state.count, 2);
  });
});

test("read recovers cleanly from corrupt checkpoint JSON", () => {
  withTempDir((dir) => {
    const file = join(dir, "checkpoint.json");
    writeFileSync(file, "{ truncated", "utf8");
    const store = createStateStore({ file });
    const { state, recovery } = store.read();
    assert.equal(state, null);
    assert.match(recovery, /unreadable/);
    const files = readdirSync(dir);
    assert.ok(files.some((name) => name.startsWith("checkpoint.json.corrupt-")));
  });
});

test("history appends one JSON line per entry", () => {
  withTempDir((dir) => {
    const file = join(dir, "checkpoint.json");
    const history = join(dir, "checkpoints.jsonl");
    const store = createStateStore({ file, historyFile: history });
    store.appendHistory({ phase: "after_superstep", superstep: 1 });
    const reopened = createStateStore({ file, historyFile: history });
    reopened.appendHistory({ phase: "after_superstep", superstep: 2 });
    const lines = readFileSync(history, "utf8")
      .trim()
      .split(/\r?\n/)
      .map((line) => JSON.parse(line));
    assert.equal(lines.length, 2);
    assert.equal(lines[0].superstep, 1);
    assert.equal(lines[1].superstep, 2);
    assert.ok(lines[0].timestamp);
  });
});
