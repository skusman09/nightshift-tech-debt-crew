import test from "node:test";
import assert from "node:assert/strict";
import { classifyIssues, parseSafeRulesExtra, summarizeMemory } from "../src/scanner/triage.js";

const issue = (key, rule, extra = {}) => ({
  key,
  source: "local",
  rule,
  message: "m",
  file: "a.js",
  line: 1,
  severity: "minor",
  type: "CODE_SMELL",
  safe: false,
  reason: "",
  ...extra,
});

test("local rules are safe and queued", () => {
  const { queue, skipped, needsReview } = classifyIssues([issue("k1", "local:var-declaration")], {
    maxIssues: 5,
    maxFailedAttempts: 2,
  });
  assert.equal(queue.length, 1);
  assert.equal(skipped.length, 0);
  assert.equal(needsReview.length, 0);
  assert.equal(queue[0].key, "k1");
});

test("security hotspots go to human review and are never queued", () => {
  const hotspot = issue("h1", "javascript:S4036", { type: "SECURITY_HOTSPOT", source: "sonar" });
  const { queue, needsReview } = classifyIssues([hotspot], { maxIssues: 5, maxFailedAttempts: 2 });
  assert.equal(queue.length, 0);
  assert.equal(needsReview.length, 1);
});

test("already-fixed and parked issues are skipped or reviewed", () => {
  const { queue, skipped, needsReview } = classifyIssues(
    [issue("fixed", "local:var-declaration"), issue("parked", "local:loose-equality")],
    {
      maxIssues: 5,
      maxFailedAttempts: 2,
      fixedKeys: new Set(["fixed"]),
      failedAttempts: { parked: 2 },
    }
  );
  assert.equal(queue.length, 0);
  assert.equal(skipped.length, 1);
  assert.equal(needsReview.length, 1);
});

test("the issue cap moves the remainder to skipped", () => {
  const issues = [issue("a", "local:var-declaration"), issue("b", "local:loose-equality")];
  const { queue, skipped } = classifyIssues(issues, { maxIssues: 1, maxFailedAttempts: 2 });
  assert.equal(queue.length, 1);
  assert.equal(skipped.length, 1);
});

test("memory facts reconstruct fixed keys and failure counts", () => {
  const records = [
    { content: JSON.stringify({ key: "k1", outcome: "fixed" }) },
    { content: JSON.stringify({ key: "k2", outcome: "failed", attempts: 2 }) },
    { content: "not json" },
  ];
  const { fixedKeys, failedAttempts } = summarizeMemory(records);
  assert.ok(fixedKeys.has("k1"));
  assert.equal(failedAttempts.k2, 2);
});

test("extra safe rules parse from a comma list", () => {
  const rules = parseSafeRulesExtra("javascript:S1, javascript:S2 ,");
  assert.ok(rules.has("javascript:S1"));
  assert.ok(rules.has("javascript:S2"));
  assert.equal(rules.size, 2);
});
