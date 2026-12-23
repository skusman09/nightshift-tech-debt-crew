import { readFile, readdir } from "node:fs/promises";
import { extname, join, relative, sep } from "node:path";

/**
 * Built-in static checks used when SONAR_TOKEN is not set: a small, honest,
 * regex-level scanner for JavaScript files. It is deliberately conservative -
 * every rule it emits has a minimal, behavior-preserving fix - and it is not
 * a parser: exotic syntax is out of its scope, which the README documents.
 */

const SCANNABLE_EXTENSIONS = new Set([".js", ".mjs", ".cjs"]);
const SKIP_DIRS = new Set(["node_modules", ".git", "dist", "build", "coverage", ".omega", "state", "runs"]);
const TEST_FILE_PATTERN = /\.(test|spec)\.[cm]?js$/;
const TEST_DIR_NAMES = new Set(["test", "tests", "__tests__", "fixtures"]);
const MAX_FILES = 200;
const MAX_FILE_BYTES = 200000;
const REPEAT_THRESHOLD = 3;
const MIN_STRING_LENGTH = 3;
const IGNORED_NUMBERS = new Set(["0", "1", "2", "-1"]);
const CONSTANT_DECLARATION = /^\s*(?:const|let)\s+[A-Za-z_$][\w$]*\s*=/;
const IMPORT_LINE = /^\s*(?:import|export)\b/;
const NUMBER_PATTERN = /(?<![\w.$])(\d+(?:\.\d+)?)/g;
const VAR_PATTERN = /(?:^|[^.\w])var\s+[A-Za-z_$]/;
const LOOSE_EQUALITY_PATTERN = /(?<![=!<>])==(?!=)|(?<![=!])!=(?!=)/;
const RETURN_LINE = /\breturn\b/;
const ELSE_OPEN = /^\s*}\s*else\b/;

function consumeQuotedChar(state, raw, i, isImportLine, lineNumber, stringLiterals) {
  const ch = raw[i];
  const next = raw[i + 1];
  if (ch === "\\") {
    state.buffer += next ?? "";
    return i + 1;
  }
  if (ch === state.quote) {
    if (state.buffer !== "" && !isImportLine) {
      stringLiterals.push({ text: state.buffer, line: lineNumber });
    }
    state.quote = "";
    state.buffer = "";
    state.code += '""';
    return i;
  }
  state.buffer += ch;
  return i;
}

function consumeCodeChar(state, raw, i) {
  const ch = raw[i];
  const next = raw[i + 1];
  if (ch === "/" && next === "/") {
    return raw.length;
  }
  if (ch === "/" && next === "*") {
    state.inBlockComment = true;
    return i + 1;
  }
  if (ch === '"' || ch === "'" || ch === "`") {
    state.quote = ch;
    return i;
  }
  state.code += ch;
  return i;
}

function scanLine(raw, lineNumber, inBlockComment, stringLiterals) {
  const isImportLine = IMPORT_LINE.test(raw);
  const state = { code: "", quote: "", buffer: "", inBlockComment };
  let i = 0;
  while (i < raw.length) {
    if (state.quote !== "") {
      i = consumeQuotedChar(state, raw, i, isImportLine, lineNumber, stringLiterals) + 1;
      continue;
    }
    if (state.inBlockComment) {
      if (raw[i] === "*" && raw[i + 1] === "/") {
        state.inBlockComment = false;
        i += 2;
      } else {
        i += 1;
      }
      continue;
    }
    i = consumeCodeChar(state, raw, i) + 1;
  }
  if (state.quote !== "" && state.buffer !== "" && !isImportLine) {
    stringLiterals.push({ text: state.buffer, line: lineNumber });
  }
  return { code: state.code, inBlockComment: state.inBlockComment };
}

/**
 * Blank out comments and string-literal contents, collecting the literals.
 * `codeLines[i]` keeps code shape (strings become `""`) so rules match code,
 * not text; `stringLiterals` carries the contents with their line numbers.
 */
function analyzeSource(source) {
  const codeLines = [];
  const stringLiterals = [];
  const lines = source.split(/\r?\n/);
  let inBlockComment = false;
  for (let index = 0; index < lines.length; index += 1) {
    const result = scanLine(lines[index], index + 1, inBlockComment, stringLiterals);
    codeLines.push(result.code);
    inBlockComment = result.inBlockComment;
  }
  return { codeLines, stringLiterals };
}

function localIssue(rule, message, file, line) {
  return {
    key: `${rule}:${file}:${line}`,
    source: "local",
    rule,
    message,
    file,
    line,
    severity: "minor",
    type: "CODE_SMELL",
    safe: false,
    reason: "",
  };
}

function detectVarDeclarations(codeLines, file) {
  const issues = [];
  codeLines.forEach((code, index) => {
    if (VAR_PATTERN.test(code)) {
      issues.push(
        localIssue(
          "local:var-declaration",
          "Variable declared with 'var': declare it 'const' or 'let' instead (block-scoped, same behavior here).",
          file,
          index + 1
        )
      );
    }
  });
  return issues;
}

function detectLooseEquality(codeLines, file) {
  const issues = [];
  codeLines.forEach((code, index) => {
    if (LOOSE_EQUALITY_PATTERN.test(code)) {
      issues.push(
        localIssue(
          "local:loose-equality",
          "Loose equality: use strict '===' / '!==' instead of '==' / '!='.",
          file,
          index + 1
        )
      );
    }
  });
  return issues;
}

function detectUnneededElse(codeLines, file) {
  const issues = [];
  for (let index = 0; index < codeLines.length - 1; index += 1) {
    const current = codeLines[index];
    const trimmed = current.trim();
    if (RETURN_LINE.test(current) && trimmed.endsWith(";")) {
      const next = codeLines.slice(index + 1).find((line) => line.trim() !== "");
      if (next !== undefined && ELSE_OPEN.test(next)) {
        issues.push(
          localIssue(
            "local:unneeded-else",
            "Unneeded 'else' after a 'return': invert the condition and drop the 'else' branch.",
            file,
            index + 2
          )
        );
      }
    }
  }
  return issues;
}

function detectRepeatedLiterals(analysis, file) {
  const issues = [];
  const stringsByLine = new Map();
  for (const literal of analysis.stringLiterals) {
    if (literal.text.length < MIN_STRING_LENGTH) {
      continue;
    }
    const entry = stringsByLine.get(literal.text) ?? { count: 0, firstLine: literal.line };
    entry.count += 1;
    stringsByLine.set(literal.text, entry);
  }
  for (const [text, entry] of stringsByLine) {
    if (entry.count >= REPEAT_THRESHOLD) {
      issues.push(
        localIssue(
          "local:repeated-literal",
          `String literal "${text}" appears ${entry.count} times: extract a named constant.`,
          file,
          entry.firstLine
        )
      );
    }
  }

  const numbersByLine = new Map();
  analysis.codeLines.forEach((code, index) => {
    if (CONSTANT_DECLARATION.test(code)) {
      return;
    }
    for (const match of code.matchAll(NUMBER_PATTERN)) {
      const literal = match[1];
      if (IGNORED_NUMBERS.has(literal)) {
        continue;
      }
      const entry = numbersByLine.get(literal) ?? { count: 0, firstLine: index + 1 };
      entry.count += 1;
      numbersByLine.set(literal, entry);
    }
  });
  for (const [literal, entry] of numbersByLine) {
    if (entry.count >= REPEAT_THRESHOLD) {
      issues.push(
        localIssue(
          "local:repeated-number",
          `Numeric literal ${literal} appears ${entry.count} times: extract a named constant.`,
          file,
          entry.firstLine
        )
      );
    }
  }
  return issues;
}

function isTestPath(relPath) {
  const segments = relPath.split(/[\\/]+/);
  return TEST_FILE_PATTERN.test(relPath) || segments.some((segment) => TEST_DIR_NAMES.has(segment));
}

async function collectFiles(rootDir, maxFiles) {
  const files = [];
  const walk = async (dir) => {
    if (files.length >= maxFiles) {
      return;
    }
    const entries = await readdir(dir, { withFileTypes: true });
    for (const entry of entries) {
      if (files.length >= maxFiles) {
        return;
      }
      if (entry.isDirectory()) {
        if (!SKIP_DIRS.has(entry.name)) {
          await walk(join(dir, entry.name));
        }
      } else if (SCANNABLE_EXTENSIONS.has(extname(entry.name))) {
        files.push(join(dir, entry.name));
      }
    }
  };
  await walk(rootDir);
  return files;
}

function scanOneFile(source, relPath) {
  const analysis = analyzeSource(source);
  return [
    ...detectVarDeclarations(analysis.codeLines, relPath),
    ...detectLooseEquality(analysis.codeLines, relPath),
    ...detectUnneededElse(analysis.codeLines, relPath),
    ...detectRepeatedLiterals(analysis, relPath),
  ];
}

/**
 * Scan JavaScript sources under `rootDir` for the built-in safe tech-debt
 * rules. Test files and directories are skipped: the crew never edits tests.
 *
 * @param {string} rootDir - absolute path of the target repository
 * @param {{ maxFiles?: number, maxFileBytes?: number }} options
 * @returns {Promise<Array<object>>}
 */
export async function scanJavaScriptFiles(
  rootDir,
  { maxFiles = MAX_FILES, maxFileBytes = MAX_FILE_BYTES } = {}
) {
  const files = await collectFiles(rootDir, maxFiles);
  const issues = [];
  for (const absolute of files) {
    const relPath = relative(rootDir, absolute).split(sep).join("/");
    if (isTestPath(relPath)) {
      continue;
    }
    let source;
    try {
      source = await readFile(absolute, "utf8");
    } catch {
      continue;
    }
    if (source.length > maxFileBytes) {
      continue;
    }
    issues.push(...scanOneFile(source, relPath));
  }
  issues.sort((a, b) => `${a.file}:${a.line}`.localeCompare(`${b.file}:${b.line}`));
  return issues;
}
