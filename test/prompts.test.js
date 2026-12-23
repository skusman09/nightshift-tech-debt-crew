import test from "node:test";
import assert from "node:assert/strict";
import { buildFixPrompt, estimateTokens } from "../src/prompts.js";

const sampleIssue = {
  key: "local:var-declaration:calc.js:9",
  rule: "local:var-declaration",
  severity: "minor",
  file: "calc.js",
  line: 9,
  message: "Use const or let instead of var.",
};

test("buildFixPrompt includes fake-fixer file marker and stays under 3k tokens", () => {
  const prompt = buildFixPrompt({ issue: sampleIssue });
  assert.match(prompt.text, /- File: calc\.js:9/);
  assert.match(prompt.text, /- Key: local:var-declaration:calc\.js:9/);
  assert.equal(prompt.truncated, false);
  assert.equal(prompt.tokens, estimateTokens(prompt.text));
  assert.ok(prompt.tokens < 3000);
});

test("buildFixPrompt truncates oversized snippets to stay within budgetChars", () => {
  const budgetChars = 600;
  const snippet = "const line = 1;\n".repeat(200);
  const prompt = buildFixPrompt({
    issue: sampleIssue,
    directive: "Keep change minimal.",
    snippet,
    budgetChars,
  });
  assert.equal(prompt.truncated, true);
  assert.ok(prompt.text.length <= budgetChars);
  assert.match(prompt.text, /- File: calc\.js:9/);
  assert.match(prompt.text, /truncated/);
});

test("buildFixPrompt strictly enforces tiny budgets", () => {
  const prompt = buildFixPrompt({ issue: sampleIssue, budgetChars: 80 });
  assert.equal(prompt.truncated, true);
  assert.ok(prompt.text.length <= 80);
});
