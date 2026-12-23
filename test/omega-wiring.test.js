import test from "node:test";
import assert from "node:assert/strict";
import { createNightShiftCrew, OMEGA_AGENT_IDS } from "../src/crew/omega-crew.js";

test("createNightShiftCrew defines 3 Omega agents and executes a validated Omega workflow", async () => {
  const events = [];
  const called = [];
  const traceSink = {
    record(event) {
      events.push(event.kind);
    },
  };
  const crew = createNightShiftCrew({ traceSink });
  const { workflow, result } = await crew.runCycleWorkflow({
    cycleNumber: 1,
    issues: [{ key: "local:var-declaration:calc.js:9" }],
    includeScan: true,
    includeReport: true,
    onScan: async () => {
      called.push("scan");
      return { queued: 1 };
    },
    onIssue: async (index) => {
      called.push(`issue:${index}`);
      return { status: "kept" };
    },
    onReport: async () => {
      called.push("report");
      return { fixed: 1 };
    },
  });

  assert.deepEqual(OMEGA_AGENT_IDS, ["scanner", "fixer", "verifier"]);
  assert.equal(workflow.id, "night-shift-cycle-1");
  const toolNodeIds = workflow.nodes.filter((node) => node.kind === "tool").map((node) => node.id);
  assert.equal(toolNodeIds.length, 3);
  assert.equal(toolNodeIds[0], "scan");
  assert.match(toolNodeIds[1], /^issue_0_/);
  assert.equal(toolNodeIds[2], "report");
  assert.equal(workflow.nodes.length, 5);
  assert.equal(result.status, "succeeded");
  assert.deepEqual(called, ["scan", "issue:0", "report"]);
  assert.ok(events.includes("workflow.started"));
  assert.ok(events.includes("workflow.step.finished"));
});
