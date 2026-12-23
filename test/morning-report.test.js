import test from "node:test";
import assert from "node:assert/strict";
import { renderMorningReport } from "../src/report/morning-report.js";

test("renderMorningReport renders empty sections honestly", () => {
  const md = renderMorningReport({
    shiftId: "shift-1",
    startedAt: "2026-12-23T00:00:00.000Z",
    finishedAt: "2026-12-23T00:01:00.000Z",
    branch: null,
    summary: "No fixes were kept tonight.",
    fixed: [],
    failed: [],
    skipped: [],
    needsReview: [],
    recoveries: [],
    targetPath: "./sample-target",
    cycles: 1,
    memoryMode: "json-fallback",
  });
  assert.match(md, /\(none — nothing was changed\)/);
  assert.match(md, /Memory backend:\*\* `json-fallback`/);
  assert.equal((md.match(/_None\._/g) ?? []).length, 5);
});

test("renderMorningReport renders tables, escapes pipes/newlines, and lists recoveries", () => {
  const md = renderMorningReport({
    shiftId: "shift-2",
    startedAt: "2026-12-23T00:00:00.000Z",
    finishedAt: "2026-12-23T01:00:00.000Z",
    branch: "night-shift/shift-2",
    summary: "1 fixed",
    fixed: [
      {
        key: "k1",
        rule: "local:var-declaration",
        file: "calc.js",
        line: 9,
        commit: "abcdef1234567890",
        notes: "ok | clean\nline2",
      },
    ],
    failed: [
      {
        key: "k2",
        rule: "local:loose-equality",
        file: "calc.js",
        line: 12,
        stage: "gate",
        reason: "tests failed",
      },
    ],
    skipped: [{ key: "k3", rule: "javascript:S999", reason: "not allowlisted" }],
    needsReview: [{ key: "h1", rule: "javascript:S4036", reason: "security hotspot" }],
    recoveries: ['resuming shift shift-2 cycle 1 after last saved step "gate:k1"'],
    targetPath: "./runs/target-workdir-shift-2",
    cycles: 1,
  });
  assert.match(md, /`night-shift\/shift-2`/);
  assert.match(md, /abcdef12/);
  assert.match(md, /ok \\\| clean line2/);
  assert.match(md, /resuming shift shift-2/);
  assert.match(md, /security hotspot/);
});
