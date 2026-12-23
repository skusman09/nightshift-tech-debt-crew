import { agent, createOmega, tool, withTraceSink } from "@future-agi/omega-sdk";
import { defineWorkflow, toolStep } from "@future-agi/omega-core/framework";
import { validateAgentWorkflow } from "@future-agi/omega-core/workflow";

export const OMEGA_AGENT_IDS = Object.freeze(["scanner", "fixer", "verifier"]);

const SAFE_STEP_ID = /[^A-Za-z0-9_-]+/g;
const LOGGED_TRACE_KINDS = new Set([
  "workflow.started",
  "workflow.finished",
  "workflow.failed",
  "workflow.step.started",
  "workflow.step.finished",
]);

function stepIdForIssue(prefix, issueKey, index) {
  const sanitized = String(issueKey ?? index).replace(SAFE_STEP_ID, "_");
  return `${prefix}_${index}_${sanitized}`;
}

function createLoggerTraceSink(logger) {
  return {
    record(event) {
      if (!event || !LOGGED_TRACE_KINDS.has(event.kind)) {
        return;
      }
      const nodeId = event.data?.nodeId;
      const suffix = nodeId ? ` (${nodeId})` : "";
      logger?.info?.("OMEGA", `${event.kind}${suffix}`);
    },
  };
}

/**
 * Define and run the 3-agent Night Shift crew workflow using
 * `@future-agi/omega-sdk` (`agent`, `tool`, `createOmega`, `withTraceSink`)
 * and `@future-agi/omega-core` (`defineWorkflow`, `toolStep`, `validateAgentWorkflow`).
 *
 * Each step delegates to the crew's deterministic, checkpointed handlers so
 * crash-resume skips already-completed issues without re-executing them.
 */
export function createNightShiftCrew({ logger, traceSink } = {}) {
  const sink = traceSink ?? createLoggerTraceSink(logger);

  function buildTools({ onScan, onIssue, onReport }) {
    const scanTool = tool({
      name: "scan_tech_debt",
      description: "Scan the target repository and triage safe tech-debt issues.",
      inputSchema: { type: "object", properties: { cycleNumber: { type: "number" } } },
      execute: async () => onScan(),
    });
    const processIssueTool = tool({
      name: "fix_verify_gate_issue",
      description: "Run Fixer, Verifier checks, and deterministic gate for one queued issue.",
      inputSchema: {
        type: "object",
        properties: {
          index: { type: "number" },
          issueKey: { type: "string" },
        },
        required: ["index", "issueKey"],
      },
      execute: async ({ index }) => onIssue(index),
    });
    const reportTool = tool({
      name: "finalize_morning_report",
      description: "Record cycle memory facts and write the honest morning report.",
      inputSchema: { type: "object", properties: { cycleNumber: { type: "number" } } },
      execute: async () => onReport(),
    });
    return { scanTool, processIssueTool, reportTool };
  }

  function buildAgents({ scanTool, processIssueTool, reportTool }) {
    const scannerAgent = agent({
      id: "scanner",
      name: "Scanner Agent",
      description: "Collects SonarQube Cloud or local JS static tech-debt findings and triages safely.",
      instructions: "Queue only allowlisted safe tech-debt rules; park security hotspots for humans.",
      tools: [scanTool],
    });
    const fixerAgent = agent({
      id: "fixer",
      name: "Fixer Agent",
      description: "Applies minimal fixes headlessly with bounded prompts and rollback on failure.",
      instructions: "Edit only the named source file and stay within the prompt and diff budgets.",
      tools: [processIssueTool],
    });
    const verifierAgent = agent({
      id: "verifier",
      name: "Verifier & Reporter Agent",
      description: "Runs target tests, enforces path/diff guardrails, commits passing fixes, and reports.",
      instructions: "Keep only passing, small, allowed fixes and write an honest morning report.",
      tools: [reportTool],
    });
    return [scannerAgent, fixerAgent, verifierAgent];
  }

  function buildCycleWorkflow({ cycleNumber, issues, tools, includeScan = true, includeReport = true }) {
    const steps = [];
    if (includeScan) {
      steps.push(toolStep("scan", tools.scanTool, { arguments: { cycleNumber } }));
    }
    issues.forEach((issue, index) => {
      steps.push(
        toolStep(stepIdForIssue("issue", issue.key, index), tools.processIssueTool, {
          arguments: { index, issueKey: issue.key },
        })
      );
    });
    if (includeReport) {
      steps.push(toolStep("report", tools.reportTool, { arguments: { cycleNumber } }));
    }
    const definition = defineWorkflow({
      id: `night-shift-cycle-${cycleNumber}`,
      name: `Night Shift Cycle ${cycleNumber}`,
      steps,
    });
    const graph = definition.workflow ?? definition;
    const validationIssues = validateAgentWorkflow(graph);
    const errors = validationIssues.filter((entry) => entry.severity === "error");
    if (errors.length > 0) {
      throw new Error(`Invalid Omega workflow: ${errors.map((entry) => entry.message).join("; ")}`);
    }
    return graph;
  }

  async function runCycleWorkflow({
    cycleNumber,
    issues,
    includeScan = true,
    includeReport = true,
    onScan = async () => ({ skipped: true }),
    onIssue = async () => ({ skipped: true }),
    onReport = async () => ({ skipped: true }),
  }) {
    const tools = buildTools({ onScan, onIssue, onReport });
    const agents = buildAgents(tools);
    const workflow = buildCycleWorkflow({
      cycleNumber,
      issues,
      tools,
      includeScan,
      includeReport,
    });
    const app = createOmega({
      agents,
      tools: [tools.scanTool, tools.processIssueTool, tools.reportTool],
      trace: sink,
    });
    const result = await withTraceSink(sink, () =>
      app.runWorkflow(
        workflow,
        { input: { cycleNumber, issueCount: issues.length } },
        { journal: false }
      )
    );
    if (result.status !== "succeeded") {
      const reason = result.error?.message ?? `workflow ended with status ${result.status}`;
      throw new Error(`Omega cycle workflow failed: ${reason}`);
    }
    return { workflow, result };
  }

  return { buildTools, buildAgents, buildCycleWorkflow, runCycleWorkflow };
}
