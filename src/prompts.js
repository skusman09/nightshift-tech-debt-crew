import { DEFAULT_MAX_PROMPT_CHARS } from "./config.js";

export const CHARS_PER_TOKEN = 4;
const TRUNCATION_SUFFIX = "\n...[truncated to stay within prompt budget]";

export function estimateTokens(text) {
  return Math.ceil(String(text ?? "").length / CHARS_PER_TOKEN);
}

function clampBudget(budgetChars) {
  if (!Number.isFinite(budgetChars) || budgetChars < 1) {
    return DEFAULT_MAX_PROMPT_CHARS;
  }
  return Math.floor(budgetChars);
}

function fitToBudget(baseText, optionalSections, budget) {
  let text = baseText;
  let truncated = false;

  for (const { heading, body } of optionalSections) {
    const cleanBody = String(body ?? "").trim();
    if (cleanBody === "") {
      continue;
    }
    const section = `\n\n${heading}\n${cleanBody}`;
    if (text.length + section.length <= budget) {
      text += section;
      continue;
    }
    truncated = true;
    const available = budget - text.length - heading.length - 3 - TRUNCATION_SUFFIX.length;
    if (available > 0) {
      text += `\n\n${heading}\n${cleanBody.slice(0, available)}${TRUNCATION_SUFFIX}`;
    }
    break;
  }

  if (text.length > budget) {
    truncated = true;
    const limit = Math.max(0, budget - TRUNCATION_SUFFIX.length);
    text = limit > 0 ? `${text.slice(0, limit)}${TRUNCATION_SUFFIX}` : text.slice(0, budget);
  }
  return { text, truncated };
}

/**
 * Build a bounded, deterministic fix prompt for one queued issue.
 * Always keeps total length at or below `budgetChars` (~4 chars/token) so
 * unattended runs stay under the 3,000-token ceiling.
 *
 * @param {{ issue: object, directive?: string, budgetChars?: number, snippet?: string }} input
 * @returns {{ text: string, tokens: number, truncated: boolean }}
 */
export function buildFixPrompt({
  issue,
  directive = "",
  budgetChars = DEFAULT_MAX_PROMPT_CHARS,
  snippet = "",
}) {
  const budget = clampBudget(budgetChars);
  const header = [
    "Apply one minimal, behavior-preserving fix for the tech-debt issue below.",
    "Rules:",
    "- Edit only the target source file (never modify tests, lockfiles, or CI config).",
    "- Keep the diff small and preserve all existing exports and behavior.",
    "- Do not run git commit or git push.",
    "",
    "## Issue",
    `- Key: ${issue.key}`,
    `- Rule: ${issue.rule}`,
    `- Severity: ${issue.severity ?? "minor"}`,
    `- File: ${issue.file}:${issue.line ?? 0}`,
    `- Message: ${issue.message ?? ""}`,
  ].join("\n");

  const { text, truncated } = fitToBudget(
    header,
    [
      { heading: "## Directive", body: directive },
      { heading: "## Relevant code", body: snippet },
    ],
    budget
  );

  return { text, tokens: estimateTokens(text), truncated };
}
