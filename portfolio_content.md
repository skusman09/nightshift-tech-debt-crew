# NightShift Tech-Debt Crew
> **Unattended overnight tech-debt remediation via a 3-agent Omega workflow, hybrid static analysis, crash-resumable checkpoints, and test-gated local Git commits.**

## 1. Project Snapshot (Portfolio Card Metadata)
* **Category**: Multi-Agent AI Engineering / Developer Tooling (CLI)
* **Role**: AI & Systems Engineer (Hackathon Build — `[PLACEHOLDER: Hackathon Name]`)
* **Tech Stack**: Node.js `>= 22.18.0` (ESM, `"type": "module"`), `@future-agi/omega-sdk` `^1.8.3`, `@future-agi/omega-core` `^1.8.3`, `@future-agi/omega-memory` `^1.8.3`, SonarQube Cloud REST API + built-in regex JS static scanner, headless coding-agent CLI (`tirion` / configurable `FIXER_COMMAND`), native Git CLI (`node:child_process` `spawn` with explicit argv), `node:test` + `node:assert/strict`, ESLint `^10.17.0` + `eslint-plugin-sonarjs` `^4.2.3`
* **Codebase Footprint**: 17 source modules (`2,523` lines in `src/`), 10 test suites + 1 fixture (`844` lines, `31` test cases in `test/`)
* **License**: MIT
* **Repository**: `[PLACEHOLDER: GitHub URL]`
* **Demo / Walkthrough**: `[PLACEHOLDER: Video/Live URL]`

## 2. Problem & Autonomous Solution
* **The Problem**: Routine technical debt (loose equality, `var` declarations, redundant `else` branches, repeated literals) steadily erodes codebases because manual triage and small refactoring PRs rarely survive feature deadlines. Letting autonomous AI editors modify repositories unattended introduces the opposite risk: unverified patches touching test suites, lockfiles, or CI configs, leaking secrets to subprocesses, looping endlessly on unfixable issues, or corrupting state after a mid-run crash.
* **The Solution**: NightShift Tech-Debt Crew runs paced, unattended shifts (`SHIFT_HOURS=6`, `CYCLE_INTERVAL_MINUTES=18`) against a target Git repository or plain directory. Each cycle scans with SonarQube Cloud (falling back to a built-in conservative JS scanner), deterministically triages only allowlisted safe rules into a bounded queue, dispatches a headless coding-agent CLI on an isolated `night-shift/<shiftId>` branch, enforces a hard verification gate (tests, forbidden paths, diff-size cap, rollback on failure), persists atomic checkpoints plus cross-cycle memory, and emits an auditable `runs/morning-report.md`—never pushing remotely.

## 3. Multi-Agent Architecture & Execution Lifecycle
* **Orchestration Flow**:
  1. `src/cli.js` parses flags (`--once` / `--demo`, `--cycles <N>`, `--scan-only`, `--fresh`), loads and validates env config via `src/config.js`, initializes the synchronous append-only logger (`src/logger.js` → `runs/night-shift.log`), and invokes `runShift()` in `src/crew/shift.js`.
  2. `runShift()` instantiates the checkpoint store (`src/state.js`), the memory wrapper (`src/memory.js`), and the 3-agent Omega crew (`src/crew/omega-crew.js`). `initializeShiftState()` reads `state/checkpoint.json`, logs any `[RECOVERY]` events, and calls `prepareWorkdir()` (`src/crew/target.js`) to either validate a clean Git repo root or copy a plain directory into `runs/target-workdir-<shiftId>` with a baseline commit on `night-shift/<shiftId>`.
  3. Inside the paced loop, `runCycle()` runs **two** validated `@future-agi/omega-core` workflows per cycle (executing with `{ journal: false }` so NightShift's own checkpoint store remains the single source of truth):
     * **Scan workflow** (`includeScan: true`, `includeReport: false`): Runs the `scan` tool step via `scanner` agent → `scanForIssues()` (`src/agents/scanner.js`), pulling from `src/sonar/sonar-client.js` or `src/scanner/local-scan.js` and classifying via `src/scanner/triage.js`.
     * **Remediation & Report workflow** (`includeScan: false`, `includeReport: true`): Runs one `issue_<index>_<sanitizedKey>` tool step per queued issue via `fixer` agent → `processIssue()` (calling `applyFix()` in `src/agents/fixer.js`, `runChecks()` and `gateFix()` in `src/agents/verifier.js`, and persisting `fix:<key>`, `verify:<key>`, `gate:<key>` checkpoints plus JSONL history), followed by the `report` tool step via `verifier` agent (`recordCycleMemory()` + `writeReport()` via `src/report/morning-report.js`).
  4. `SIGINT`/`SIGTERM` handlers flip an `interrupted` flag so the supervisor stops cleanly at the next issue boundary while leaving `state/checkpoint.json` intact for resumption.

* **Mermaid System Diagram**:

```mermaid
flowchart TD
    CLI["CLI Entry (src/cli.js)"] --> Shift["Shift Supervisor (src/crew/shift.js)"]
    Shift --> Config["Config & Logger (src/config.js, src/logger.js)"]
    Shift --> Target["Target Workspace Isolation (src/crew/target.js)"]
    Target -->|"Plain / nested dir"| CopyDir["Copy to runs/target-workdir-{shiftId} + git init baseline"]
    Target -->|"Clean Git repo root"| Branch["Checkout night-shift/{shiftId}"]
    CopyDir --> Branch

    Shift --> Omega1["Omega Scan Workflow (src/crew/omega-crew.js)"]
    Omega1 --> Scanner["Scanner Agent (src/agents/scanner.js)"]
    Scanner -->|"SONAR_TOKEN + SONAR_PROJECT_KEY"| Sonar["SonarClient API (src/sonar/sonar-client.js)"]
    Scanner -->|"Unset or API error"| LocalScan["Local JS Scanner (src/scanner/local-scan.js)"]
    Sonar --> Triage["Deterministic Allowlist Triage (src/scanner/triage.js)"]
    LocalScan --> Triage
    Triage -->|"Safe queue (capped by MAX_ISSUES_PER_CYCLE)"| Omega2["Omega Fix/Verify/Report Workflow"]
    Triage -->|"Hotspots / Vulns / Max failures"| HumanList["Needs Human Review"]
    Triage -->|"Already fixed / Non-allowlisted / Over cap"| SkipList["Skipped List"]

    Omega2 --> Fixer["Fixer Agent (src/agents/fixer.js + src/prompts.js)"]
    Fixer -->|"Headless CLI, minimal env, timeout"| Verifier["Verifier Checks (src/agents/verifier.js: runChecks)"]
    Fixer -->|"Non-zero exit / timeout"| Rollback["Rollback Uncommitted Edits (src/git.js)"]
    Verifier --> Gate["Verifier Gate (src/agents/verifier.js: gateFix)"]
    Gate -->|"Diff > 0, allowed paths, <= MAX_DIFF_LINES, tests pass"| Commit["Local Git Commit with Marker (never pushes)"]
    Gate -->|"Empty / Forbidden / Oversized / Failing tests"| Rollback

    Shift --> State["Atomic Checkpoints (src/state.js: checkpoint.json + checkpoints.jsonl)"]
    Omega2 --> Memory["Agent Memory (src/memory.js: FileMemoryStore + EPERM JSON fallback)"]
    Memory -->|"Next cycle fixedKeys & failedAttempts"| Triage
    Rollback --> State
    Commit --> State
    Omega2 --> Report["Morning Report (src/report/morning-report.js -> runs/morning-report.md)"]
    Config --> Log["Audit Log (runs/night-shift.log)"]
```

## 4. Core Engineering Pillars (Deep-Dive)

### 1. Multi-Agent Crew & Prompt Architecture (`src/crew/`, `src/agents/`, `src/prompts.js`)
* **Three explicit Omega agents (`OMEGA_AGENT_IDS = ["scanner", "fixer", "verifier"]`)**: `createNightShiftCrew()` in `src/crew/omega-crew.js` defines `scanner` (`Scanner Agent`), `fixer` (`Fixer Agent`), and `verifier` (`Verifier & Reporter Agent`) via `@future-agi/omega-sdk` (`agent`, `tool`, `createOmega`, `withTraceSink`), wiring three tools: `scan_tech_debt`, `fix_verify_gate_issue`, and `finalize_morning_report`.
* **Validated DAG workflows & trace bridging**: `buildCycleWorkflow()` constructs graphs with `defineWorkflow()` and `toolStep()` from `@future-agi/omega-core/framework` and validates them upfront with `validateAgentWorkflow()` from `@future-agi/omega-core/workflow`, throwing on any error-severity issue. `createLoggerTraceSink()` forwards `workflow.started`, `workflow.finished`, `workflow.failed`, `workflow.step.started`, and `workflow.step.finished` events into `runs/night-shift.log` under `[OMEGA]`.
* **Note on model configuration**: `src/config.js` parses `OMEGA_LIVE_MODEL` into `config.omega.liveModel`, though `src/crew/omega-crew.js` currently leaves it unwired and runs the Omega orchestration layer deterministically and keyless, delegating code edits solely to `FIXER_COMMAND`.
* **Deterministic handoff & bounded prompts**: Each issue is passed through `buildFixPrompt()` (`src/prompts.js`), which estimates tokens at `CHARS_PER_TOKEN = 4` and strictly enforces `MAX_PROMPT_CHARS = 11600` (`~2,900` tokens, `< 3,000`). Optional `## Directive` and `## Relevant code` sections are appended only if they fit, otherwise truncated with `\n...[truncated to stay within prompt budget]`. Prompts are written to `runs/prompts/<sanitizedKey>.md` and passed via `--prompt @<path>` to avoid OS command-line length limits. (Note: `src/agents/fixer.js` currently invokes `buildFixPrompt()` with `directive: ""` and omits `snippet`, so the headless coding agent reads the target file directly inside `workdir`.)
* **Real prompt artifact (`runs/prompts/local_loose-equality_calc.js_12.md`)** — `460` chars (`~115` tokens):
  ```markdown
  Apply one minimal, behavior-preserving fix for the tech-debt issue below.
  Rules:
  - Edit only the target source file (never modify tests, lockfiles, or CI config).
  - Keep the diff small and preserve all existing exports and behavior.
  - Do not run git commit or git push.

  ## Issue
  - Key: local:loose-equality:calc.js:12
  - Rule: local:loose-equality
  - Severity: minor
  - File: calc.js:12
  - Message: Loose equality: use strict '===' / '!==' instead of '==' / '!='.
  ```
* **Subprocess hardening in `src/agents/fixer.js`**: `resolveFixerInvocation()` runs `.js`/`.mjs`/`.cjs` script fixtures directly via `process.execPath` and resolves Windows executables (`.exe`/`.com`) on `PATH` without spawning a shell. `buildFixerEnv()` restricts child environment variables to `BASELINE_ENV_KEYS` plus `FIXER_ENV_PASSTHROUGH`, preventing secrets like `SONAR_TOKEN` from leaking into the coding-agent process. A wall-clock timeout sends `SIGKILL` after `timeoutSeconds * 1000 + 5000` ms (`KILL_GRACE_MS = 5000`), triggering rollback of any partial uncommitted edits.

### 2. Hybrid Static Analysis & Triage (`src/sonar/sonar-client.js`, `src/scanner/`)
* **SonarQube Cloud client (`src/sonar/sonar-client.js`)**: When both `SONAR_TOKEN` and `SONAR_PROJECT_KEY` are set, `createSonarClient()` queries `/api/issues/search` (`issueStatuses=OPEN`, `ps=100`, up to `MAX_PAGES = 10` / `1,000` issues) and `/api/hotspots/search` (`status=TO_REVIEW`, `ps=20`) using Bearer authentication and `AbortSignal.timeout(30000)`. HTTP `429` responses retry up to `MAX_ATTEMPTS = 3`, honoring `Retry-After` (default `30s`, floor `1s`, cap `120s`) with multiplicative jitter (`0.8`–`1.2`). `fetchImpl`, `sleep`, and `random` are dependency-injected for deterministic testing. Issues normalize to `sonar:<rule>:<file>:<line>` (stripping `<projectKey>:`) and hotspots to `sonar-hotspot:<key>` with `type: "SECURITY_HOTSPOT"`.
* **Built-in local static fallback (`src/scanner/local-scan.js`)**: If Sonar credentials are absent—or if the Sonar API throws—`scanForIssues()` logs a warning and falls back to `scanJavaScriptFiles()`, distinguishing `source` values `"sonar"`, `"local"`, and `"local-fallback"`. It scans `.js`/`.mjs`/`.cjs` files (skipping `node_modules`, `.git`, `dist`, `build`, `coverage`, `.omega`, `state`, `runs`, plus test dirs/files; capped at `200` files and `200,000` bytes). A single-pass line lexer strips `//` and `/* */` comments and collapses quoted/template literals to `""` (while collecting non-import strings) so 4 conservative detectors match code shape rather than text:
  * `local:var-declaration`
  * `local:loose-equality`
  * `local:unneeded-else` (after a `;`-terminated `return`)
  * `local:repeated-literal` (strings length `>= 3`, count `>= 3`) & `local:repeated-number` (count `>= 3`, ignoring `0`, `1`, `2`, `-1` and `const`/`let` declarations)
* **Deterministic allowlist triage (`src/scanner/triage.js`)**: `classifyIssues()` enforces safety before anything enters the queue:
  1. `fixedKeys` (from memory) → `skipped` (`"already fixed by an earlier night shift"`).
  2. `SECURITY_HOTSPOT` or `VULNERABILITY` → `needsReview` (never auto-fixed).
  3. `failedAttempts[key] >= maxFailedAttempts` → `needsReview` (prevents retry loops).
  4. Allowlist check: `local:` prefix rules always qualify; Sonar issues require `type === "CODE_SMELL"`, severity in `{info, minor}`, and membership in `SAFE_SONAR_RULES` (`javascript:S1192`, `javascript:S109`, `javascript:S108`, `javascript:S1066`, `javascript:S1854`) or `SONAR_SAFE_RULES_EXTRA`. Everything else → `skipped`.
  5. Deterministic sorting by `fixPriority()` (`SEVERITY_WEIGHT`: `info=0`, `minor=1`, `major/critical/blocker=3`, default `2`; `effortWeight`: `0` if `line > 0` else `2`) then `key.localeCompare()`, capped at `MAX_ISSUES_PER_CYCLE` (overflow moves to `skipped` for subsequent cycles).

### 3. Verification Gate & Safe Git Isolation (`src/agents/verifier.js`, `src/git.js`, `src/crew/target.js`)
* **Workspace isolation (`src/crew/target.js`)**: `isGitRepoRoot()` compares `git rev-parse --show-toplevel` against the target path (lowercased on Windows). If a target is a plain directory—including `./sample-target` nested inside this repo—it is copied via `cpSync()` to `runs/target-workdir-<shiftId>`, initialized with `git init --initial-branch <baseBranch>`, committed as `"baseline: sample target before the night shift"`, and switched to `night-shift/<shiftId>`. If the target is an existing Git repo root, `prepareWorkdir()` refuses to start unless `git status --porcelain` is empty.
* **Shell-free Git layer (`src/git.js`)**: Resolves the `git` binary from fixed system install paths (`Program Files\Git\...` on Windows; `/usr/bin/git`, `/usr/local/bin/git`, `/opt/homebrew/bin/git` on POSIX) and invokes `spawn()` with explicit argument arrays and `windowsHide: true`. `diffSummary()` aggregates both `git diff --numstat HEAD` and untracked files (`git ls-files --others --exclude-standard`, line-counted up to `512 KiB`) so newly created files cannot bypass size or path guardrails.
* **Test execution (`runChecks()` in `src/agents/verifier.js`)**: Parses `TARGET_TEST_CMD` via `splitCommand()` (no shell), swaps `"node"` for `process.execPath`, and enforces a 5-minute `SIGKILL` timeout (`TESTS_TIMEOUT_MS = 300000`).
* **Idempotent 6-step deterministic gate (`gateFix()` in `src/agents/verifier.js`)**:
  1. Checks `hasCommitWithMarker(workdir, "night-shift-fix: <key>")` first—if already committed prior to a crash, returns `kept` without re-checking or duplicating commits.
  2. Discards if `diff.filesChanged === 0` (`"fix produced no changes"`).
  3. Reverts and discards if any tracked or untracked path matches `FORBIDDEN_DIRS` (`test`, `tests`, `__tests__`, `.github`, `.circleci`), `FORBIDDEN_FILES` (`package-lock.json`, `yarn.lock`, `pnpm-lock.yaml`, `.gitlab-ci.yml`, `azure-pipelines.yml`, `Jenkinsfile`), or `TEST_FILE_PATTERN` (`/\.(test|spec)\.[cm]?js$/`).
  4. Reverts and discards if `insertions + deletions > config.fixer.maxDiffLines` (`200` default).
  5. Reverts and discards if `!checks.passed`.
  6. Stages all changes and commits locally (`git commit --no-verify`) with marker `night-shift-fix: <key>\n\n<rule>: <message>`. Never pushes or opens PRs.

### 4. Crash-Resumable Checkpointing & Agent Memory (`src/state.js`, `src/memory.js`, `state/`)
* **Atomic checkpointing (`src/state.js`)**: `writeJsonAtomic()` writes formatted JSON to a sibling temp file (`${file}.${process.pid}.${tmpCounter}.tmp`), calls `fsyncSync()` and `closeSync()`, and promotes it with `renameWithRetry()` (up to 5 attempts with linear `15 * attempt` ms backoff via `Atomics.wait` on a `SharedArrayBuffer` to handle transient Windows `EPERM`/`EBUSY`/`EACCES` locks). If `checkpoint.json` is truncated or corrupt on startup, `read()` moves it aside to `checkpoint.json.corrupt-<timestamp>` and emits a recovery notice instead of crashing.
* **Actual checkpoint schema (`state/checkpoint.json`)** from a recorded run:
  ```json
  {
    "version": 1,
    "shiftId": "2026-12-23T21-31-48-387Z",
    "phase": "scanning",
    "cycle": null,
    "workdir": "D:\\HDD-DATA\\PROJECTS\\HACKATHON\\nightshift-tech-debt-crew\\runs\\target-workdir-2026-12-23T21-31-48-387Z",
    "cycles": 1,
    "fixed": [],
    "failed": [
      {
        "key": "local:loose-equality:calc.js:12",
        "source": "local",
        "rule": "local:loose-equality",
        "message": "Loose equality: use strict '===' / '!==' instead of '==' / '!='.",
        "file": "calc.js",
        "line": 12,
        "severity": "minor",
        "type": "CODE_SMELL",
        "safe": true,
        "reason": "fixer exited with code 1",
        "stage": "fix"
      }
    ],
    "skipped": [
      { "key": "local:unneeded-else:calc.js:14", "rule": "local:unneeded-else", "reason": "beyond this cycle's issue cap; reconsidered next cycle" },
      { "key": "local:var-declaration:calc.js:9", "rule": "local:var-declaration", "reason": "beyond this cycle's issue cap; reconsidered next cycle" }
    ],
    "needsReview": [],
    "recoveries": [],
    "startedAt": "2026-12-23T21:31:48.388Z",
    "branch": "night-shift/2026-12-23T21-31-48-387Z"
  }
  ```
  *(Note: `skipped[]` items also retain `file`, `line`, `message`, and `severity` fields; abbreviated above for readability.)*
* **Append-only step journal (`state/checkpoints.jsonl`)**: `appendHistory()` logs one JSON line per transition (`scan:<n>`, `fix:<key>`, `verify:<key>`, `gate:<key>`) with ISO-8601 timestamps. Sample from the repo:
  ```jsonl
  {"timestamp":"2026-12-23T21:31:49.382Z","shiftId":"2026-12-23T21-31-48-387Z","step":"scan:1","source":"local","queued":1}
  {"timestamp":"2026-12-23T21:32:12.050Z","shiftId":"2026-12-23T21-31-48-387Z","step":"fix:local:loose-equality:calc.js:12","ok":false}
  {"timestamp":"2026-12-23T21:32:12.491Z","shiftId":"2026-12-23T21-31-48-387Z","step":"gate:local:loose-equality:calc.js:12","decision":"discarded"}
  ```
* **Cross-shift memory with Windows `EPERM` fallback (`src/memory.js`)**: Wraps `@future-agi/omega-memory`'s `FileMemoryStore` (scope `"global"`, tags `["night-shift", outcome]`, importance `0.8`). On Windows without Developer Mode/elevation, `FileMemoryStore` lock symlinks can throw `EPERM`; `isSymlinkEpermError()` detects this and switches transparently to `json-fallback` mode backed by `writeJsonAtomic()` (writing to `memory.json`, or `memory.json.fallback.json` if an unrecognized non-fallback file exists). `recordCycleMemory()` deduplicates per `(shiftId, cycle, key)` and writes `attempts: 1`, which `summarizeMemory()` accumulates so repeated failures cross `MAX_FAILED_ATTEMPTS` and park for humans.

### 5. Automated Morning Reporting (`src/report/morning-report.js`)
* **Honest, deterministic Markdown output (`runs/morning-report.md`)**: `renderMorningReport()` generates fixed sections with pipe/newline-escaped table cells (`_None._` when empty): Metadata (`Shift`, `Started`, `Finished`, `Target`, `Working branch`, `Cycles completed`, `Memory backend`), **Executive summary**, **Fixed tonight** (8-char commit SHA), **Failed or reverted** (`stage`, `reason`), **Skipped**, **Needs human review**, **Crash recoveries**, and **Honest limits**. When `fixed.length === 0`, `shift.js` passes `branch: null`, rendering `(none — nothing was changed)` so reviewers are never misled by an empty branch.
* **Synchronous secret-redacted audit log (`runs/night-shift.log`)**: `createLogger()` appends ISO-8601 lines immediately via `appendFileSync()` with levels `INFO`, `WARN`, `ERROR`, `HANDOFF`, and `RECOVERY`, redacting `process.env.SONAR_TOKEN` (and any `redactValues`) to `[REDACTED]`.
* **Evidence from the repo's recorded runs (`runs/night-shift.log`)**:
  * **6-hour multi-cycle shift (`2026-12-23T11:42:46Z`–`17:38:56Z`, 20 cycles at `1080s` pacing)**: Cycle 1 kept `local:loose-equality:calc.js:12` (`abc3e92d`, `~115` tokens) and `local:unneeded-else:calc.js:14` (`f8f86fb4`, `~119` tokens), and rolled back `local:var-declaration:calc.js:9` (`exit 1`, `~125` tokens). Cycle 2 skipped the 2 fixed issues and retried only `var-declaration` (failed again). Cycles 3–20 (and subsequent cycle 21) logged `queued=0 skipped=2 review=1`—confirming persistent memory stopped retry loops automatically.
  * **Isolated single-cycle run (`2026-12-23T21-31-48-387Z`, reflected in `runs/morning-report.md` and `state/`)**: `tirion` exited with code 1 on `local:loose-equality:calc.js:12`, uncommitted edits were rolled back, `FileMemoryStore` hit Windows `EPERM` and fell back to `json-fallback` (`state/memory.json`), and the report honestly summarized `No fixes were kept tonight.`

## 5. Reliability & Testing Strategy (`test/`)
All tests use Node's built-in `node:test` and `node:assert/strict` (`npm test` → `node --test "test/**/*.test.js"`), isolating filesystem tests in `os.tmpdir()` via `mkdtempSync()` and cleaning up in `finally` blocks. ESLint 10 with `eslint-plugin-sonarjs` (`recommended` ruleset) enforces code quality across `src/` and `test/`.

| Test File | Cases | What It Proves |
| --- | --- | --- |
| `test/crash-resume.test.js` | 1 | Spawns real `src/cli.js --once --fresh` with an inline fixer that completes issue 1, stalls on issue 2, gets killed via `SIGKILL`, then resumes without `--fresh`; asserts issue 1 executed **exactly once**, `[RECOVERY] resuming shift` appears in both log and morning report, and cycle finishes with `cycles === 1`. |
| `test/gate.test.js` | 7 | Tests `isForbiddenPath()` (tests, lockfiles, CI configs, Windows backslashes), `splitCommand()` quoted parsing, and `gateFix()` against empty diffs, forbidden tracked edits, untracked forbidden files (`package-lock.json`), oversized diffs, failing tests (verifying rollback), and idempotent replay on an existing marker commit even when tests fail on replay. |
| `test/e2e-cycle.test.js` | 1 | Runs a complete keyless cycle via `src/cli.js --once --fresh` against a copy of `sample-target/` using `test/fixtures/fake-fixer-cli.mjs` (which parses `--prompt @file` and deterministically rewrites `var` → `const`); verifies branch creation, `calc.js` edit, `[SCAN]`/`[HANDOFF]`/`[REPORT]` log lines, and `morning-report.md`. |
| `test/omega-wiring.test.js` | 1 | Asserts `OMEGA_AGENT_IDS` equals `["scanner", "fixer", "verifier"]`, builds a 5-node validated Omega DAG (`input`, `scan`, `issue_0_*`, `report`, `final`), verifies execution order, and confirms `workflow.started` / `workflow.step.finished` trace events fire. |
| `test/state.test.js` | 4 | Verifies atomic write/read round-trips leave zero `.tmp` files, atomic `mutate()` persistence, corrupt JSON quarantine (`checkpoint.json.corrupt-<timestamp>` + recovery message), and append-only `checkpoints.jsonl` line formatting. |
| `test/memory.test.js` | 3 | Tests `isSymlinkEpermError()`, transparent fallback to `json-fallback` with reload durability when `FileMemoryStore.put()` throws `EPERM`, and compatibility with the real `@future-agi/omega-memory` `FileMemoryStore`. |
| `test/triage.test.js` | 6 | Covers allowlisting of `local:` rules, routing `SECURITY_HOTSPOT` to `needsReview`, skipping `fixedKeys`, parking issues at `maxFailedAttempts`, capping queue size, `summarizeMemory()` resilience to non-JSON content, and `parseSafeRulesExtra()`. |
| `test/prompts.test.js` | 3 | Verifies `- File:` / `- Key:` markers stay under `3,000` tokens, oversized snippets truncate cleanly within `budgetChars`, and tiny budgets (`80` chars) are strictly respected. |
| `test/morning-report.test.js` | 2 | Confirms empty sections render `_None._` (all 5 sections) with `(none — nothing was changed)` and `memoryMode`, and verifies pipe/newline escaping, 8-char commit truncation, and recovery rendering. |
| `test/config.test.js` | 3 | Checks safe unattended defaults (including prompt budget `< 3,000` tokens), URL trailing-slash trimming, `FIXER_ENV_PASSTHROUGH` parsing, directory overrides, and rejection of invalid integers or permission modes. |

*Coverage note*: `src/sonar/sonar-client.js` supports injectable `fetchImpl`, `sleep`, and `random` for unit testing, and `src/scanner/local-scan.js` is exercised end-to-end via `e2e-cycle.test.js` and `crash-resume.test.js`, though neither module currently has a dedicated unit test file in `test/`.

## 6. Key Technical Challenges & Trade-Offs
1. **Preventing Infinite LLM Retry Loops Across Shifts (`src/memory.js`, `src/scanner/triage.js`)**: Re-running a coding agent overnight against an issue it repeatedly fails wastes compute and risks noisy diffs. *Trade-off*: NightShift persists every `fixed` and `failed` outcome (`attempts: 1`) into memory and deterministically parks any key once cumulative failures reach `MAX_FAILED_ATTEMPTS` (`2`). While a transient fixer outage counts toward the failure cap (requiring a human review or `--fresh` / memory reset), it guarantees bounded unattended retries—as proven in `runs/night-shift.log`, where cycles 3–21 stopped invoking `tirion` on `local:var-declaration:calc.js:9`.
2. **Idempotent Crash Recovery Without Duplicate Commits (`src/state.js`, `src/crew/omega-crew.js`, `src/agents/verifier.js`)**: Relying solely on framework-managed workflow journals can diverge from Git state on hard `SIGKILL`. *Trade-off*: NightShift disables Omega's internal journal (`{ journal: false }`) and coordinates durability via three mechanisms: atomic `tmp` + `fsync` + `rename` writes to `checkpoint.json` (with Windows `EPERM`/`EBUSY`/`EACCES` retry backoff), append-only `checkpoints.jsonl` step records, and Git commit markers (`night-shift-fix: <key>`). An in-flight step restarts from `discardUncommitted()`, trading rare duplicate work on a single interrupted issue for zero lost progress and zero duplicate commits.
3. **Cross-Platform Windows Safety vs. Third-Party Lock Semantics (`src/memory.js`, `src/git.js`, `src/agents/fixer.js`)**: Unprivileged Windows environments fail symlink creation (`EPERM`) inside `@future-agi/omega-memory`'s `FileMemoryStore`, and shell-based subprocess calls introduce quoting bugs and injection risks. *Trade-off*: Wrapping `FileMemoryStore` with a symlink-`EPERM` JSON fallback loses multi-process symlink locking in degraded mode, while gaining zero-crash persistence on standard Windows machines. Similarly, avoiding shells entirely (`spawn` with explicit argv, fixed Git binary paths, `process.execPath` for JS fixtures, and allowlisted child envs) reduces flexibility for complex shell pipelines in `TARGET_TEST_CMD` in exchange for deterministic Windows execution and secret isolation.
4. **Isolating Dirty & Nested Target Worktrees vs. Local Rule Fidelity (`src/crew/target.js`, `src/scanner/local-scan.js`)**: Running automated edits against a repository subdirectory (like `./sample-target`) would silently mutate the outer project repo if naive Git commands ran against it. *Trade-off*: Checking `git rev-parse --show-toplevel` equality isolates plain/nested directories into `runs/target-workdir-<shiftId>` (leaving `sample-target/` untouched) while refusing dirty Git repo roots. On the scanning side, the zero-dependency regex/lexer fallback (`local-scan.js`) intentionally trades AST completeness for instant, keyless operation when SonarQube Cloud credentials are absent, covering 5 conservative smells while leaving exotic JS syntax and deeper security analysis to SonarCloud.

## 7. CLI Usage, Configuration & Artifacts

### CLI Commands & Flags (`src/cli.js` & `package.json`)
`package.json` scripts:
* `npm start` — `node --env-file-if-exists=.env src/cli.js`
* `npm run demo` — `node --env-file-if-exists=.env src/cli.js --demo`
* `npm test` — `node --test "test/**/*.test.js"`
* `npm run lint` — `eslint .` (ESLint 10 + `eslint-plugin-sonarjs`, ignoring `node_modules/`, `runs/`, `state/`, `sample-target/`, `test/fixtures/`)

CLI flags parsed by `src/cli.js`:
* `--once` / `--demo` — Run a single cycle and exit.
* `--cycles <N>` — Stop after `N` completed cycles (validates positive integer).
* `--scan-only` — Run only the scan/triage step without creating a target workdir or invoking the fixer, then write the morning report.
* `--fresh` — Ignore any existing `state/checkpoint.json` and start a new `shiftId`.

### Environment Configuration (`.env.example`)
| Key | Default | Description |
| --- | --- | --- |
| `SONAR_TOKEN` | _(empty)_ | SonarQube Cloud bearer token (empty triggers local JS scan; redacted in logs) |
| `SONAR_URL` | `https://sonarcloud.io` | SonarQube Cloud base URL (trailing slashes trimmed) |
| `SONAR_ORGANIZATION` | _(empty)_ | SonarQube Cloud organization key |
| `SONAR_PROJECT_KEY` | _(empty)_ | SonarQube Cloud project key |
| `SONAR_SAFE_RULES_EXTRA` | _(empty)_ | Comma-separated extra Sonar rule IDs appended to the safe allowlist |
| `TARGET_REPO_PATH` | `./sample-target` | Target repo root (must be clean) or plain directory copied into `runs/` |
| `TARGET_TEST_CMD` | `node --test` | Verification command run by `runChecks()` (no shell) |
| `BASE_BRANCH` | `main` | Initial branch used when initializing copied plain-directory targets |
| `SHIFT_HOURS` | `6` | Unattended shift wall-clock cap in hours |
| `CYCLE_INTERVAL_MINUTES` | `18` | Sleep interval between consecutive cycles in minutes |
| `MAX_ISSUES_PER_CYCLE` | `3` | Maximum triaged issues queued per cycle |
| `MAX_FAILED_ATTEMPTS` | `2` | Cumulative failed attempts before parking an issue for human review |
| `FIXER_COMMAND` | `tirion` | Headless coding-agent CLI binary or `.js`/`.mjs`/`.cjs` fixture script |
| `FIXER_TIMEOUT_SECONDS` | `600` | Per-issue wall-clock timeout before `SIGKILL` (plus `5s` grace) |
| `FIXER_PERMISSION_MODE` | `fail-on-ask` | Unattended permission mode: `auto-approve-ask`, `allow-and-record`, or `fail-on-ask` |
| `FIXER_ENV_PASSTHROUGH` | _(empty)_ | Comma-separated extra env var names forwarded to the fixer subprocess |
| `MAX_PROMPT_CHARS` | `11600` | Hard prompt character budget (`~2,900` tokens at `4` chars/token) |
| `MAX_DIFF_LINES` | `200` | Maximum allowed `insertions + deletions` per verified commit |
| `STATE_DIR` | `state` | Directory override for checkpoint and memory files |
| `RUNS_DIR` | `runs` | Directory override for logs, prompts, temp workdirs, and reports |
| `OMEGA_LIVE_MODEL` | _(empty)_ | Optional model string parsed into config (unused in current keyless crew wiring) |

### Sonar Configuration (`sonar-project.properties` & `.sonarcloud.properties`)
* `sonar-project.properties`:
  * `sonar.projectKey=nightshift-tech-debt-crew`
  * `sonar.sources=src`
  * `sonar.tests=test`
  * `sonar.test.inclusions=test/**/*.test.js`
  * `sonar.exclusions=node_modules/**,runs/**,state/**,sample-target/**,test/fixtures/**`
  * `sonar.sourceEncoding=UTF-8`
  * `sonar.javascript.node.maxspace=4096`
* `.sonarcloud.properties`: Mirrors `sonar.sources=src`, `sonar.tests=test`, and the same `sonar.exclusions` pattern for SonarCloud automatic analysis.

### Generated Artifacts (`runs/` and `state/`, both gitignored)
* `runs/morning-report.md` — Final human-readable Markdown summary (fixed, failed/reverted, skipped, needs human review, crash recoveries, memory mode, honest limits).
* `runs/night-shift.log` — Synchronous ISO-8601 audit trail (`[INFO]`, `[WARN]`, `[ERROR]`, `[HANDOFF]`, `[RECOVERY]`, `[OMEGA]`).
* `runs/prompts/<sanitizedKey>.md` — Bounded fix prompt written per issue and passed via `--prompt @<path>`.
* `runs/target-workdir-<shiftId>/` — Isolated Git clone/copy created when `TARGET_REPO_PATH` is a plain or nested directory (holds the `night-shift/<shiftId>` branch).
* `state/checkpoint.json` — Latest atomically persisted shift state (`phase`, `cycle.queue`, `cycle.progress`, `fixed`, `failed`, `skipped`, `needsReview`, `recoveries`, `workdir`, `branch`).
* `state/checkpoints.jsonl` — Append-only JSONL history of completed steps (`scan:<n>`, `fix:<key>`, `verify:<key>`, `gate:<key>`).
* `state/memory.json` (or `memory.json.fallback.json`) — Persistent cross-shift memory records storing `omega-file` or `json-fallback` outcomes to prevent repeated fixes and infinite retry loops.

## 8. Portfolio & Resume Ready-to-Use Copy

### Portfolio Grid Card Blurb (44 words)
Built an unattended 3-agent Node.js CLI that scans Git repositories for safe tech debt, dispatches headless coding-agent fixes under strict token budgets, enforces test-and-diff verification gates on isolated branches, recovers cleanly from mid-cycle crashes via atomic JSON/JSONL checkpoints, and delivers an auditable morning report.

### 3 High-Impact Resume Bullets
* **Multi-Agent Orchestration & Hybrid Static Analysis**: Architected **NightShift Tech-Debt Crew**, a Node.js 22 ESM CLI orchestrating 3 `@future-agi/omega-sdk` / `omega-core` agents (`scanner`, `fixer`, `verifier`) with validated DAG workflows, a retry-aware SonarQube Cloud REST client (`429` `Retry-After` + jitter), and a built-in JS static scanner fallback—feeding deterministic allowlist triage that keeps security hotspots out of automated queues.
* **Test-Gated Remediation & Fault-Tolerant State**: Engineered crash-resumable shift execution combining atomic `tmp` + `fsync` + `rename` checkpointing (`checkpoint.json`), append-only step journals (`checkpoints.jsonl`), cross-shift failure-cap memory (`@future-agi/omega-memory` with Windows symlink-`EPERM` JSON fallback), and idempotent Git commit markers—verified by a `SIGKILL` crash-resume test ensuring completed issues run exactly once.
* **Security-Hardened Subprocess & Verification Guardrails**: Built a shell-free execution layer (`spawn` with explicit argv, allowlisted child env preventing `SONAR_TOKEN` leakage, `5s`-grace `SIGKILL` timeouts, and fixed-path Git resolution) paired with a 6-step verification gate blocking test/lockfile/CI edits, oversized diffs (`> 200` lines), and failing test suites before committing locally to isolated `night-shift/<shiftId>` branches—backed by 31 `node:test` cases and ESLint 10 (`eslint-plugin-sonarjs`).
