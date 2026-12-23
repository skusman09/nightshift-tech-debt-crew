# Night Shift Tech Debt Crew

A modular 3-agent Node.js ESM crew that runs unattended overnight against a target Git repository: it scans for safe tech debt, invokes a headless coding-agent CLI (`tirion`) to apply minimal fixes, verifies each fix against the target's tests and guardrails, commits only passing changes on a `night-shift/<shiftId>` branch, and writes an honest morning report.

## Architecture

```text
CLI (src/cli.js)
 └─ Shift supervisor (src/crew/shift.js)
     ├─ Config loader (src/config.js) + Timestamped logger (src/logger.js -> runs/night-shift.log)
     ├─ Crash-safe checkpoint store (src/state.js -> state/checkpoint.json + checkpoints.jsonl)
     ├─ Memory store wrapper (src/memory.js -> @future-agi/omega-memory FileMemoryStore + Windows EPERM JSON fallback)
     ├─ Omega 3-agent workflow (src/crew/omega-crew.js -> @future-agi/omega-sdk + @future-agi/omega-core)
     ├─ Worktree prep (src/crew/target.js -> night-shift/<shiftId>; copies plain dirs like sample-target)
     └─ Cycle loop (paced by SHIFT_HOURS=6, CYCLE_INTERVAL_MINUTES=18)
         ├─ 1. Scanner Agent (src/agents/scanner.js)
         │     ├─ SonarQube Cloud API (src/sonar/sonar-client.js) when SONAR_TOKEN & SONAR_PROJECT_KEY are set
         │     ├─ Built-in local JS static scanner fallback (src/scanner/local-scan.js)
         │     └─ Deterministic allowlist triage (src/scanner/triage.js)
         ├─ 2. Fixer Agent (src/agents/fixer.js)
         │     ├─ Bounded prompts < 3,000 tokens (src/prompts.js, MAX_PROMPT_CHARS=11600)
         │     └─ Headless CLI via explicit arg arrays (no shell interpolation), Windows binary resolution, timeout, rollback
         └─ 3. Verifier & Reporter Agent (src/agents/verifier.js, src/report/morning-report.js)
               ├─ Runs TARGET_TEST_CMD via spawn (no shell)
               ├─ Blocks edits to tests, lockfiles, CI configs, and oversized diffs (> MAX_DIFF_LINES)
               ├─ Commits passing fixes locally on night-shift/<shiftId> (never pushes)
               └─ Writes runs/morning-report.md
```

### Windows Guards

- **No symlink crashes:** `@future-agi/omega-memory`'s `FileMemoryStore` creates lock symlinks that can throw `EPERM` on Windows without Developer Mode or elevation. `src/memory.js` catches symlink `EPERM` errors cleanly, logs a warning, and falls back to atomic JSON persistence.
- **No shell injection or quoting issues:** `src/git.js`, `src/agents/fixer.js`, and `src/agents/verifier.js` spawn processes using explicit argument arrays (`shell: false`). Node script fixers (`.js`/`.mjs`/`.cjs`) run via `process.execPath`.
- **Safe nested targets:** `src/crew/target.js` checks `git rev-parse --show-toplevel` so `./sample-target` nested inside this repository is copied into `runs/target-workdir-<shiftId>` instead of mutating the outer repo.
- **Crash-safe state:** `src/state.js` writes `state/checkpoint.json` atomically (`tmp` + `fsync` + `rename` with transient Windows retry) after every step.

## Setup (Windows PowerShell)

Requirements: Node.js `>= 22.18.0` and Git on `PATH`.

```powershell
Copy-Item .env.example .env
npm.cmd install
npm.cmd run lint      # ESLint 10 + eslint-plugin-sonarjs (0 errors, 0 warnings)
npm.cmd test          # Unit, E2E keyless cycle, and crash-resume tests
npm.cmd run demo      # Runs one cycle on ./sample-target
```

To run a deterministic keyless demo without invoking live `tirion`:

```powershell
$env:FIXER_COMMAND = ".\test\fixtures\fake-fixer-cli.mjs"
npm.cmd run demo
Remove-Item Env:FIXER_COMMAND
```

CLI flags: `--once` / `--demo`, `--cycles <N>`, `--scan-only`, `--fresh`.

## Pull-the-Plug Test (Crash-Resume)

1. Start a fresh run against the sample target using the deterministic fake fixer (or run `node --test test/crash-resume.test.js` for the automated proof):
   ```powershell
   $env:FIXER_COMMAND = ".\test\fixtures\fake-fixer-cli.mjs"
   node --env-file-if-exists=.env src/cli.js --fresh --once
   ```
2. Interrupt the process mid-cycle with `Ctrl+C` (or kill the PID).
3. Inspect `state/checkpoint.json` — `phase` is `"fixing"` and finished steps (`fix:<key>`, `verify:<key>`, `gate:<key>`) are persisted.
4. Resume without `--fresh`:
   ```powershell
   node --env-file-if-exists=.env src/cli.js --once
   ```
5. Check `runs/night-shift.log` and `runs/morning-report.md` for `[RECOVERY]` lines confirming the shift resumed after the last saved step without repeating completed issues.

## Configuration (`.env`)

| Variable | Default | Purpose |
| --- | --- | --- |
| `SONAR_TOKEN` | _(empty)_ | SonarQube Cloud bearer token (empty triggers local JS scan) |
| `SONAR_URL` | `https://sonarcloud.io` | SonarQube Cloud base URL |
| `SONAR_ORGANIZATION` | _(empty)_ | SonarQube Cloud organization key |
| `SONAR_PROJECT_KEY` | _(empty)_ | SonarQube Cloud project key |
| `SONAR_SAFE_RULES_EXTRA` | _(empty)_ | Comma-separated extra safe Sonar rule IDs |
| `TARGET_REPO_PATH` | `./sample-target` | Target repo root or plain directory |
| `TARGET_TEST_CMD` | `node --test` | Verification command run by the Verifier |
| `BASE_BRANCH` | `main` | Initial branch when initializing a copied target |
| `SHIFT_HOURS` | `6` | Unattended shift duration cap (hours) |
| `CYCLE_INTERVAL_MINUTES` | `18` | Delay between cycles (minutes) |
| `MAX_ISSUES_PER_CYCLE` | `3` | Max queued issues processed per cycle |
| `MAX_FAILED_ATTEMPTS` | `2` | Failed attempts before parking for human review |
| `FIXER_COMMAND` | `tirion` | Headless coding-agent CLI binary or `.mjs` fixture |
| `FIXER_TIMEOUT_SECONDS` | `600` | Per-issue wall-clock timeout |
| `FIXER_PERMISSION_MODE` | `fail-on-ask` | `auto-approve-ask`, `allow-and-record`, or `fail-on-ask` |
| `FIXER_ENV_PASSTHROUGH` | _(empty)_ | Extra env var names forwarded to the fixer |
| `MAX_PROMPT_CHARS` | `11600` | Prompt character cap (~2,900 tokens, strictly `< 3,000`) |
| `MAX_DIFF_LINES` | `200` | Max insertions + deletions allowed per fix |
| `STATE_DIR` | `state` | Checkpoint and memory directory |
| `RUNS_DIR` | `runs` | Logs, prompts, temp workdirs, and morning report |
| `OMEGA_LIVE_MODEL` | _(empty)_ | Optional live model setting (unused in keyless mode) |

## Safety & Limits

- Operates only on branch `night-shift/<shiftId>`; refuses dirty target repositories.
- Never pushes or opens PRs — branches remain local for human review.
- Blocks automated edits to `test/`, `tests/`, `__tests__/`, `*.test.*`, `*.spec.*`, lockfiles, and CI config files.
- Discards fixes with no changes, failing tests, forbidden paths, or diffs exceeding `MAX_DIFF_LINES`.
- Security hotspots and vulnerabilities are never auto-fixed; they appear under **Needs human review**.
- Local static fallback is a conservative regex-level JS scanner, not a full AST parser.

## Dependencies

Runtime dependencies are strictly limited to `@future-agi/omega-core`, `@future-agi/omega-sdk`, and `@future-agi/omega-memory` (zero `@omega/*` packages).

## AI Disclosure

- **Tirion:** Planning, initial scaffolding, and runtime fixes.
- **Omega (`@future-agi/omega-*`):** Agent orchestration and persistent memory layer (`FileMemoryStore` with Windows symlink `EPERM` JSON fallback).
- **Antigravity:** Post-interruption audit, debugging, Windows hardening, test expansion, and lint/verification pass.

## AI Tools Used
- **Tirion** (project scaffolding and live headless Fixer agent)
- **Gemini & Antigravity** (architecture review, debugging, and documentation assistance)
