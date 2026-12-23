const SECTION_EMPTY = "_None._";

function escapeCell(value) {
  return String(value ?? "").replaceAll("\r", " ").replaceAll("\n", " ").replaceAll("|", "\\|");
}

function table(rows, columns) {
  if (rows.length === 0) {
    return SECTION_EMPTY;
  }
  const header = `| ${columns.map(escapeCell).join(" | ")} |`;
  const divider = `| ${columns.map(() => "---").join(" | ")} |`;
  const body = rows.map((row) => `| ${row.map(escapeCell).join(" | ")} |`).join("\n");
  return `${header}\n${divider}\n${body}`;
}

function fixedRows(fixed) {
  return fixed.map((item) => [
    `\`${item.key}\``,
    item.rule,
    `\`${item.file}:${item.line}\``,
    item.commit ? String(item.commit).slice(0, 8) : "-",
    item.notes ?? "tests passed, guardrails clean",
  ]);
}

function failedRows(failed) {
  return failed.map((item) => [
    `\`${item.key}\``,
    item.rule,
    `\`${item.file}:${item.line}\``,
    item.stage ?? "fix",
    item.reason ?? "unknown",
  ]);
}

function skippedRows(skipped) {
  return skipped.map((item) => [`\`${item.key}\``, item.rule, item.reason]);
}

/**
 * Render the honest Morning Report. Every section is deterministic: the crew
 * never invents a fix, and anything not verified is reported as such.
 *
 * @param {{ shiftId: string, startedAt: string, finishedAt: string, branch: string|null,
 *           summary: string, fixed: Array<object>, failed: Array<object>,
 *           skipped: Array<object>, needsReview: Array<object>, recoveries: Array<string>,
 *           targetPath: string, cycles: number, memoryMode?: string }} report
 * @returns {string} markdown
 */
export function renderMorningReport(report) {
  const recoveries = report.recoveries.length === 0
    ? SECTION_EMPTY
    : report.recoveries.map((line) => `- ${line}`).join("\n");
  const memoryLine = report.memoryMode ? `\n- **Memory backend:** \`${report.memoryMode}\`` : "";
  return `# Morning Report — Night Shift Tech Debt Crew

- **Shift:** \`${report.shiftId}\`
- **Started:** ${report.startedAt}
- **Finished:** ${report.finishedAt}
- **Target:** \`${report.targetPath}\`
- **Working branch:** ${report.branch ? `\`${report.branch}\`` : "(none — nothing was changed)"}
- **Cycles completed:** ${report.cycles}${memoryLine}

## Executive summary

${report.summary}

## Fixed tonight

${table(fixedRows(report.fixed), ["Issue", "Rule", "File", "Commit", "Notes"])}

## Failed or reverted

${table(failedRows(report.failed), ["Issue", "Rule", "File", "Stage", "Reason"])}

## Skipped

${table(skippedRows(report.skipped), ["Issue", "Rule", "Why"])}

## Needs human review

${table(skippedRows(report.needsReview), ["Issue", "Rule", "Why"])}

## Crash recoveries

${recoveries}

## Honest limits

- A fix is kept only when the target's test command passes and the change stays within the size and path guardrails.
- An in-flight step re-runs after a crash, so unfinished fix steps restart from a clean working tree.
- Nothing is pushed: review the branch above before merging.
- Security hotspots are never auto-fixed; they are listed under "Needs human review".
`;
}
