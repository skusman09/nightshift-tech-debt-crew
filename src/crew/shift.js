import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { createStateStore } from "../state.js";
import { createMemoryStore } from "../memory.js";
import { scanForIssues } from "../agents/scanner.js";
import { applyFix } from "../agents/fixer.js";
import { gateFix, runChecks } from "../agents/verifier.js";
import { discardUncommitted, hasCommitWithMarker } from "../git.js";
import { renderMorningReport } from "../report/morning-report.js";
import { createNightShiftCrew } from "./omega-crew.js";
import { prepareWorkdir } from "./target.js";

const SHIFT_HOURS_MS = 3600 * 1000;
const MINUTE_MS = 60 * 1000;

function sleep(ms) {
  return new Promise((resolveSleep) => setTimeout(resolveSleep, ms));
}

function newShiftId() {
  return new Date().toISOString().replaceAll(":", "-").replaceAll(".", "-");
}

function progressOf(state) {
  return state?.cycle?.progress ?? {};
}

function stepDone(state, stepId) {
  return Boolean(progressOf(state)[stepId]);
}

function hasMemoryEntry(records, shiftId, cycleNumber, key) {
  return records.some((record) => {
    try {
      const fact = JSON.parse(record.content);
      return fact.shiftId === shiftId && fact.cycle === cycleNumber && fact.key === key;
    } catch {
      return false;
    }
  });
}

function collectResults(state) {
  const queue = state.cycle?.queue ?? [];
  const progress = progressOf(state);
  const fixed = [];
  const failed = [];
  for (const issue of queue) {
    const gate = progress[`gate:${issue.key}`];
    if (!gate) {
      continue;
    }
    if (gate.decision === "kept") {
      fixed.push({ ...issue, commit: gate.commit, notes: gate.reason });
    } else {
      failed.push({ ...issue, stage: gate.stage ?? "gate", reason: gate.reason });
    }
  }
  return { fixed, failed };
}

function writeReport(config, state, logger, memoryMode) {
  mkdirSync(dirname(config.paths.morningReportFile), { recursive: true });
  const fixedCount = state.fixed?.length ?? 0;
  const failedCount = state.failed?.length ?? 0;
  const skippedCount = state.skipped?.length ?? 0;
  const report = renderMorningReport({
    shiftId: state.shiftId,
    startedAt: state.startedAt ?? new Date().toISOString(),
    finishedAt: new Date().toISOString(),
    branch: fixedCount > 0 ? `night-shift/${state.shiftId}` : null,
    summary:
      fixedCount > 0
        ? `${fixedCount} issue(s) fixed and verified; ${failedCount} attempted fix(es) reverted; ${skippedCount} issue(s) skipped.`
        : "No fixes were kept tonight.",
    fixed: state.fixed ?? [],
    failed: state.failed ?? [],
    skipped: state.skipped ?? [],
    needsReview: state.needsReview ?? [],
    recoveries: state.recoveries ?? [],
    targetPath: state.workdir ?? config.target.repoPath,
    cycles: state.cycles ?? 0,
    memoryMode,
  });
  writeFileSync(config.paths.morningReportFile, report, "utf8");
  logger.info("REPORT", `morning report written to ${config.paths.morningReportFile}`);
}

async function recordCycleMemory({ memoryStore, state, cycleNumber, fixed, failed }) {
  const existing = await memoryStore.list();
  for (const item of fixed) {
    if (!hasMemoryEntry(existing, state.shiftId, cycleNumber, item.key)) {
      await memoryStore.put({
        shiftId: state.shiftId,
        cycle: cycleNumber,
        key: item.key,
        rule: item.rule,
        file: item.file,
        outcome: "fixed",
        attempts: 1,
        commit: item.commit ?? null,
        timestamp: new Date().toISOString(),
      });
    }
  }
  for (const item of failed) {
    if (!hasMemoryEntry(existing, state.shiftId, cycleNumber, item.key)) {
      await memoryStore.put({
        shiftId: state.shiftId,
        cycle: cycleNumber,
        key: item.key,
        rule: item.rule,
        file: item.file,
        outcome: "failed",
        attempts: 1,
        reason: item.reason ?? "discarded",
        timestamp: new Date().toISOString(),
      });
    }
  }
}

async function processIssue({ issue, config, logger, stateStore, workdir }) {
  let state = stateStore.snapshot() ?? stateStore.read().state;
  if (stepDone(state, `gate:${issue.key}`)) {
    return state;
  }

  let fixProgress = progressOf(state)[`fix:${issue.key}`];
  if (!fixProgress) {
    logger.handoff("scanner", "fixer", `issue ${issue.key} (${issue.rule}) ${issue.file}:${issue.line}`);
    if (!(await hasCommitWithMarker(workdir, `night-shift-fix: ${issue.key}`))) {
      await discardUncommitted(workdir);
    }
    const fixResult = await applyFix({ issue, config, workdir, logger });
    const reason = fixResult.timedOut
      ? `fixer timed out after ${config.fixer.timeoutSeconds}s`
      : `fixer exited with code ${fixResult.exitCode}`;
    logger.handoff("fixer", "verifier", `issue ${issue.key}: ${reason}`);
    fixProgress = { ok: fixResult.ok, exitCode: fixResult.exitCode, timedOut: fixResult.timedOut, reason };
    state = stateStore.mutate((currentState) => ({
      ...currentState,
      cycle: {
        ...currentState.cycle,
        progress: {
          ...currentState.cycle.progress,
          [`fix:${issue.key}`]: fixProgress,
        },
      },
    }));
    stateStore.appendHistory({ shiftId: state.shiftId, step: `fix:${issue.key}`, ok: fixResult.ok });
  }

  if (!fixProgress.ok) {
    const failedGate = {
      decision: "discarded",
      stage: "fix",
      reason: fixProgress.reason ?? `fixer exited with code ${fixProgress.exitCode}`,
    };
    if (!(await hasCommitWithMarker(workdir, `night-shift-fix: ${issue.key}`))) {
      await discardUncommitted(workdir);
    }
    state = stateStore.mutate((currentState) => ({
      ...currentState,
      cycle: {
        ...currentState.cycle,
        progress: {
          ...currentState.cycle.progress,
          [`gate:${issue.key}`]: failedGate,
        },
      },
    }));
    stateStore.appendHistory({ shiftId: state.shiftId, step: `gate:${issue.key}`, decision: "discarded" });
    return state;
  }

  const checks = await runChecks({ config, workdir, logger });
  state = stateStore.mutate((currentState) => ({
    ...currentState,
    cycle: {
      ...currentState.cycle,
      progress: {
        ...currentState.cycle.progress,
        [`verify:${issue.key}`]: { passed: checks.passed, exitCode: checks.exitCode },
      },
    },
  }));
  stateStore.appendHistory({ shiftId: state.shiftId, step: `verify:${issue.key}`, passed: checks.passed });

  const gate = await gateFix({ issue, checks, config, workdir, logger });
  state = stateStore.mutate((currentState) => ({
    ...currentState,
    cycle: {
      ...currentState.cycle,
      progress: {
        ...currentState.cycle.progress,
        [`gate:${issue.key}`]: gate,
      },
    },
  }));
  stateStore.appendHistory({ shiftId: state.shiftId, step: `gate:${issue.key}`, decision: gate.decision });
  return state;
}

async function initializeShiftState({ config, logger, stateStore, options }) {
  const { state: saved, recovery } = stateStore.read();
  if (recovery) {
    logger.recovery(recovery);
  }
  let state = saved;
  if (!state || options.fresh) {
    state = stateStore.write({
      version: 1,
      shiftId: newShiftId(),
      phase: "scanning",
      cycle: null,
      workdir: null,
      cycles: 0,
      fixed: [],
      failed: [],
      skipped: [],
      needsReview: [],
      recoveries: recovery ? [recovery] : [],
      startedAt: new Date().toISOString(),
    });
  } else if (recovery) {
    state = stateStore.mutate((currentState) => ({
      ...currentState,
      recoveries: [...(currentState.recoveries ?? []), recovery],
    }));
  }

  if (state.phase === "fixing") {
    const lastStep = Object.keys(state.cycle?.progress ?? {}).at(-1) ?? "scan";
    const message = `resuming shift ${state.shiftId} cycle ${state.cycle?.number} after last saved step "${lastStep}"`;
    logger.recovery(message);
    state = stateStore.mutate((currentState) => ({
      ...currentState,
      recoveries: [...(currentState.recoveries ?? []), message],
    }));
  }
  if (!state.workdir && !options.scanOnly) {
    const prepared = await prepareWorkdir(config, state.shiftId);
    state = stateStore.mutate((currentState) => ({
      ...currentState,
      workdir: prepared.path,
      branch: prepared.branch,
    }));
    logger.info("TARGET", `working tree: ${prepared.path} (branch ${prepared.branch})`);
  }
  return state;
}

async function runScanPhase({ config, logger, stateStore, memoryFacts, scanOnly }) {
  const current = stateStore.snapshot() ?? stateStore.read().state;
  const cycleNumber = (current.cycles ?? 0) + 1;
  logger.info("SCAN", `cycle ${cycleNumber}: scanning ${config.target.repoPath}`);
  const scan = await scanForIssues(config, memoryFacts, { logger });
  logger.info(
    "SCAN",
    `source=${scan.source} queued=${scan.queue.length} skipped=${scan.skipped.length} review=${scan.needsReview.length}`
  );
  const nextState = stateStore.mutate((currentState) => ({
    ...currentState,
    phase: scanOnly ? "scanning" : "fixing",
    cycle: scanOnly ? null : { number: cycleNumber, progress: {}, queue: scan.queue },
    skipped: [...(currentState.skipped ?? []), ...scan.skipped],
    needsReview: [...(currentState.needsReview ?? []), ...scan.needsReview],
  }));
  stateStore.appendHistory({
    shiftId: nextState.shiftId,
    step: `scan:${cycleNumber}`,
    source: scan.source,
    queued: scan.queue.length,
  });
  return { state: nextState, source: scan.source, queued: scan.queue.length };
}

/**
 * Run one full cycle through the Omega workflow engine: scan, then
 * fix/verify/gate each queued issue one step at a time, saving state after
 * every step. A crash between steps resumes at the next unfinished step; a
 * crash mid-step re-runs that step from a clean tree.
 */
export async function runCycle({ config, logger, stateStore, memoryStore, crew, shouldStop, scanOnly = false }) {
  let state = stateStore.snapshot() ?? stateStore.read().state;
  const activeMemory = memoryStore ?? createMemoryStore({ file: config.paths.memoryFile, logger });
  const activeCrew = crew ?? createNightShiftCrew({ logger });
  const memoryFacts = await activeMemory.load();

  if (!state.cycle) {
    await activeCrew.runCycleWorkflow({
      cycleNumber: (state.cycles ?? 0) + 1,
      issues: [],
      includeScan: true,
      includeReport: false,
      onScan: async () => {
        const scanned = await runScanPhase({ config, logger, stateStore, memoryFacts, scanOnly });
        state = scanned.state;
        return { source: scanned.source, queued: scanned.queued };
      },
    });
    if (scanOnly) {
      writeReport(config, state, logger, activeMemory.mode);
      return state;
    }
  }

  const cycleNumber = state.cycle.number;
  const queue = state.cycle.queue;
  await activeCrew.runCycleWorkflow({
    cycleNumber,
    issues: queue,
    includeScan: false,
    includeReport: true,
    onIssue: async (index) => {
      const issue = queue[index];
      if (shouldStop?.()) {
        logger.info("CYCLE", `stopping before issue ${issue.key} due to interrupt signal`);
        return { status: "interrupted", key: issue.key };
      }
      state = await processIssue({ issue, config, logger, stateStore, workdir: state.workdir });
      const gate = progressOf(state)[`gate:${issue.key}`];
      return { status: gate?.decision ?? "skipped", key: issue.key };
    },
    onReport: async () => {
      if (shouldStop?.()) {
        return { status: "interrupted" };
      }
      const { fixed, failed } = collectResults(state);
      await recordCycleMemory({ memoryStore: activeMemory, state, cycleNumber, fixed, failed });
      state = stateStore.mutate((currentState) => ({
        ...currentState,
        phase: "scanning",
        cycle: null,
        cycles: (currentState.cycles ?? 0) + 1,
        fixed: [...(currentState.fixed ?? []), ...fixed],
        failed: [...(currentState.failed ?? []), ...failed],
      }));
      writeReport(config, state, logger, activeMemory.mode);
      return { fixed: fixed.length, failed: failed.length };
    },
  });
  return state;
}

/**
 * Run a shift: one or more paced cycles until the shift length or cycle cap
 * is reached. State is saved after every step; SIGINT/SIGTERM logs an
 * interruption and leaves the checkpoint for a later resume.
 */
export async function runShift(config, logger, options = {}) {
  const stateStore = createStateStore({
    file: config.paths.checkpointFile,
    historyFile: config.paths.checkpointHistoryFile,
  });
  const memoryStore = createMemoryStore({ file: config.paths.memoryFile, logger });
  const crew = createNightShiftCrew({ logger });
  let state = await initializeShiftState({ config, logger, stateStore, options });

  let interrupted = false;
  const onSignal = () => {
    interrupted = true;
    logger.info("SIGNAL", "interrupted; the checkpoint keeps the last completed step");
  };
  process.on("SIGINT", onSignal);
  process.on("SIGTERM", onSignal);

  const deadline = Date.now() + config.shift.hours * SHIFT_HOURS_MS;
  const intervalMs = config.shift.cycleIntervalMinutes * MINUTE_MS;
  let cycles = 0;
  try {
    while (!interrupted) {
      await runCycle({
        config,
        logger,
        stateStore,
        memoryStore,
        crew,
        shouldStop: () => interrupted,
        scanOnly: Boolean(options.scanOnly),
      });
      if (!interrupted) {
        cycles += 1;
      }
      state = stateStore.snapshot();
      const hitCap = options.scanOnly || options.once || (options.maxCycles > 0 && cycles >= options.maxCycles);
      if (interrupted || hitCap || Date.now() + intervalMs > deadline) {
        break;
      }
      logger.info("PACING", `sleeping ${Math.round(intervalMs / 1000)}s until the next cycle`);
      await sleep(intervalMs);
    }
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
  }
  writeReport(config, state, logger, memoryStore.mode);
  return { interrupted, cycles };
}
