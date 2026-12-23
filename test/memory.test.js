import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createMemoryStore, isSymlinkEpermError } from "../src/memory.js";
import { createLogger } from "../src/logger.js";

test("isSymlinkEpermError recognizes Windows symlink EPERM failures", () => {
  const err = Object.assign(
    new Error("EPERM: operation not permitted, symlink 'a' -> 'b.lock'"),
    { code: "EPERM" }
  );
  assert.equal(isSymlinkEpermError(err), true);
  assert.equal(isSymlinkEpermError(new Error("network down")), false);
});

test("createMemoryStore falls back to atomic JSON when FileMemoryStore throws EPERM", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nightshift-mem-"));
  const file = join(dir, "memory.json");
  const logFile = join(dir, "test.log");
  const logger = createLogger({ file: logFile, mirror: false });
  const failingFactory = () => ({
    async load() {},
    async list() {
      return [];
    },
    async put() {
      throw Object.assign(
        new Error("EPERM: operation not permitted, symlink 'lock' -> 'memory.json.lock'"),
        { code: "EPERM" }
      );
    },
  });

  try {
    const store = createMemoryStore({ file, logger }, { storeFactory: failingFactory });
    await store.load();
    await store.put({ key: "k1", outcome: "fixed", shiftId: "s1", cycle: 1 });
    assert.equal(store.mode, "json-fallback");

    const reopened = createMemoryStore({ file, logger }, { storeFactory: failingFactory });
    const loaded = await reopened.load();
    assert.equal(reopened.mode, "json-fallback");
    assert.equal(loaded.length, 1);
    assert.equal(JSON.parse(loaded[0].content).key, "k1");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("createMemoryStore never crashes with real @future-agi/omega-memory FileMemoryStore", async () => {
  const dir = mkdtempSync(join(tmpdir(), "nightshift-mem-real-"));
  const file = join(dir, "memory.json");
  const logger = createLogger({ mirror: false });
  try {
    const store = createMemoryStore({ file, logger });
    await store.load();
    await store.put({ key: "k-real", outcome: "fixed", shiftId: "s1", cycle: 1 });
    const records = await store.list();
    assert.equal(records.length, 1);
    assert.equal(JSON.parse(records[0].content).key, "k-real");
    assert.ok(store.mode === "omega-file" || store.mode === "json-fallback");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
