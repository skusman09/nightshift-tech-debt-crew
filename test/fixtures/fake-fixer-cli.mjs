/**
 * Stand-in for the coding-agent CLI (`tirion`) used by keyless tests and the
 * demo: it accepts the same `--prompt @file` arguments and applies one
 * deterministic, behavior-preserving fix (rewrites `var` to `const`) to the
 * file named in the prompt.
 */
import { readFile, writeFile } from "node:fs/promises";

const VAR_DECLARATION = /\bvar\s+([A-Za-z_$][\w$]*)\s*=/;
const PROMPT_ARG_PREFIX = "@";

async function main() {
  const args = process.argv.slice(2);
  const promptIndex = args.indexOf("--prompt");
  if (promptIndex === -1 || promptIndex + 1 >= args.length) {
    process.stderr.write("fake-fixer: --prompt @file is required\n");
    process.exit(1);
  }
  const promptArg = args[promptIndex + 1];
  const promptFile = promptArg.startsWith(PROMPT_ARG_PREFIX) ? promptArg.slice(1) : promptArg;
  const prompt = await readFile(promptFile, "utf8");
  const fileMatch = /- File: (.+):(\d+)/.exec(prompt);
  if (!fileMatch) {
    process.stderr.write("fake-fixer: no issue file in the prompt\n");
    process.exit(1);
  }
  const file = fileMatch[1];
  const source = await readFile(file, "utf8");
  const fixed = source.replace(VAR_DECLARATION, "const $1 =");
  if (fixed === source) {
    process.stdout.write("fake-fixer: nothing to change\n");
    return;
  }
  await writeFile(file, fixed);
  process.stdout.write(`fake-fixer: rewrote var to const in ${file}\n`);
}

main().catch((error) => {
  process.stderr.write(`fake-fixer: ${error.message}\n`);
  process.exit(1);
});
