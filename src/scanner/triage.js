/**
 * Triage: decide which found issues an unattended crew may fix tonight.
 * Safety is enforced here, deterministically, before anything is queued -
 * a live model may re-rank the queue, but it can never widen it.
 */

const SAFE_LOCAL_PREFIX = "local:";
const SAFE_SONAR_RULES = new Set([
  "javascript:S1192", // duplicated string literals
  "javascript:S109", // magic numbers used as literals
  "javascript:S108", // nested blocks should not be empty
  "javascript:S1066", // collapsible if statements
  "javascript:S1854", // unused assignments (dead stores)
]);
const SAFE_SEVERITIES = new Set(["info", "minor"]);
const SEVERITY_WEIGHT = new Map([
  ["info", 0],
  ["minor", 1],
  ["major", 3],
  ["critical", 3],
  ["blocker", 3],
]);

/** Parse the `SONAR_SAFE_RULES_EXTRA` comma-separated rule list. */
export function parseSafeRulesExtra(raw) {
  return new Set(
    String(raw ?? "")
      .split(",")
      .map((entry) => entry.trim())
      .filter((entry) => entry !== "")
  );
}

/**
 * Read back the gatekeeper facts from memory records written by earlier
 * shifts: which issue keys were fixed (never re-queue) and how many times
 * each failed (park them for human review after the configured maximum).
 *
 * @param {Array<{ content: string, tags?: string[] }>} records
 */
export function summarizeMemory(records) {
  const fixedKeys = new Set();
  const failedAttempts = {};
  for (const record of records ?? []) {
    let fact;
    try {
      fact = JSON.parse(record.content);
    } catch {
      continue;
    }
    if (typeof fact?.key !== "string") {
      continue;
    }
    if (fact.outcome === "fixed") {
      fixedKeys.add(fact.key);
    } else if (fact.outcome === "failed") {
      failedAttempts[fact.key] = (failedAttempts[fact.key] ?? 0) + (fact.attempts ?? 1);
    }
  }
  return { fixedKeys, failedAttempts };
}

function isSafe(issue, safeRules) {
  if (issue.rule.startsWith(SAFE_LOCAL_PREFIX)) {
    return true;
  }
  return (
    issue.type === "CODE_SMELL" &&
    SAFE_SEVERITIES.has(issue.severity) &&
    (SAFE_SONAR_RULES.has(issue.rule) || safeRules.has(issue.rule))
  );
}

function fixPriority(issue) {
  const severityWeight = SEVERITY_WEIGHT.get(issue.severity) ?? 2;
  const effortWeight = issue.line > 0 ? 0 : 2;
  return severityWeight + effortWeight;
}

function record(issue, reason) {
  return {
    key: issue.key,
    rule: issue.rule,
    file: issue.file,
    line: issue.line,
    message: issue.message,
    severity: issue.severity,
    reason,
  };
}

/**
 * Classify found issues into the fix queue, the skip list and the
 * needs-human-review list. Pure and deterministic.
 *
 * @param {Array<object>} issues - raw issues from SonarQube Cloud or the local scan
 * @param {{ maxIssues: number, maxFailedAttempts: number, safeRulesExtra?: Set<string>,
 *           fixedKeys?: Set<string>, failedAttempts?: Record<string, number> }} options
 */
export function classifyIssues(
  issues,
  { maxIssues, maxFailedAttempts, safeRulesExtra = new Set(), fixedKeys = new Set(), failedAttempts = {} }
) {
  const safeRules = safeRulesExtra;
  const queue = [];
  const skipped = [];
  const needsReview = [];

  for (const issue of issues) {
    const failedCount = failedAttempts[issue.key] ?? 0;
    if (fixedKeys.has(issue.key)) {
      skipped.push(record(issue, "already fixed by an earlier night shift"));
      continue;
    }
    if (issue.type === "SECURITY_HOTSPOT" || issue.type === "VULNERABILITY") {
      needsReview.push(record(issue, "security-sensitive finding: a human must review it"));
      continue;
    }
    if (failedCount >= maxFailedAttempts) {
      needsReview.push(
        record(issue, `parked after ${failedCount} failed fix attempts: needs human review`)
      );
      continue;
    }
    if (!isSafe(issue, safeRules)) {
      skipped.push(record(issue, `rule ${issue.rule} is not on the safe auto-fix allowlist`));
      continue;
    }
    queue.push({ ...issue, safe: true, reason: "safe tech-debt rule" });
  }

  queue.sort((a, b) => fixPriority(a) - fixPriority(b) || a.key.localeCompare(b.key));
  const selected = queue.slice(0, maxIssues);
  for (const issue of queue.slice(maxIssues)) {
    skipped.push(record(issue, "beyond this cycle's issue cap; reconsidered next cycle"));
  }
  return { queue: selected, skipped, needsReview };
}
