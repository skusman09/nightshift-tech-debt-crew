# Morning Report — Night Shift Tech Debt Crew

- **Shift:** `2026-12-23T21-31-48-387Z`
- **Started:** 2026-12-23T21:31:48.388Z
- **Finished:** 2026-12-23T21:32:12.767Z
- **Target:** `D:\HDD-DATA\PROJECTS\HACKATHON\nightshift-tech-debt-crew\runs\target-workdir-2026-12-23T21-31-48-387Z`
- **Working branch:** (none — nothing was changed)
- **Cycles completed:** 1
- **Memory backend:** `json-fallback`

## Executive summary

No fixes were kept tonight.

## Fixed tonight

_None._

## Failed or reverted

| Issue | Rule | File | Stage | Reason |
| --- | --- | --- | --- | --- |
| `local:loose-equality:calc.js:12` | local:loose-equality | `calc.js:12` | fix | fixer exited with code 1 |

## Skipped

| Issue | Rule | Why |
| --- | --- | --- |
| `local:unneeded-else:calc.js:14` | local:unneeded-else | beyond this cycle's issue cap; reconsidered next cycle |
| `local:var-declaration:calc.js:9` | local:var-declaration | beyond this cycle's issue cap; reconsidered next cycle |

## Needs human review

_None._

## Crash recoveries

_None._

## Honest limits

- A fix is kept only when the target's test command passes and the change stays within the size and path guardrails.
- An in-flight step re-runs after a crash, so unfinished fix steps restart from a clean working tree.
- Nothing is pushed: review the branch above before merging.
- Security hotspots are never auto-fixed; they are listed under "Needs human review".
