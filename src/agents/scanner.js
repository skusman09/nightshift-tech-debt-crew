import { createSonarClient } from "../sonar/sonar-client.js";
import { scanJavaScriptFiles } from "../scanner/local-scan.js";
import { classifyIssues, parseSafeRulesExtra, summarizeMemory } from "../scanner/triage.js";

/**
 * Scanner Agent: collect candidate issues (SonarQube Cloud when a token is
 * configured, otherwise the built-in local scan), then triage them through the
 * deterministic safety gate into a fix queue plus skip and review lists.
 *
 * @param {ReturnType<import("../config.js").loadConfig>} config
 * @param {Array<{ content: string }>} memoryFacts - issue facts recorded by earlier shifts
 */
export async function scanForIssues(config, memoryFacts = [], { logger } = {}) {
  const { fixedKeys, failedAttempts } = summarizeMemory(memoryFacts);
  const safeRulesExtra = parseSafeRulesExtra(config.sonar.safeRulesExtra);
  let issues;
  let source;
  if (config.sonar.token !== "" && config.sonar.projectKey !== "") {
    try {
      const client = createSonarClient(config.sonar);
      const open = await client.fetchOpenIssues();
      const hotspots = await client.fetchHotspots();
      issues = [...open, ...hotspots];
      source = "sonar";
    } catch (error) {
      logger?.warn?.(
        "SCAN",
        `SonarQube Cloud scan failed (${error.message}); falling back to local JS scan`
      );
      issues = await scanJavaScriptFiles(config.target.repoPath);
      source = "local-fallback";
    }
  } else {
    if (config.sonar.token !== "" && config.sonar.projectKey === "") {
      logger?.warn?.(
        "SCAN",
        "SONAR_TOKEN is set without SONAR_PROJECT_KEY; falling back to local JS scan"
      );
    }
    issues = await scanJavaScriptFiles(config.target.repoPath);
    source = "local";
  }
  const triage = classifyIssues(issues, {
    maxIssues: config.shift.maxIssuesPerCycle,
    maxFailedAttempts: config.shift.maxFailedAttempts,
    safeRulesExtra,
    fixedKeys,
    failedAttempts,
  });
  return { source, ...triage };
}
