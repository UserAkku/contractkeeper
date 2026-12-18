# The three-minute demo

One regression carries the whole story. The blocked case appears at the end, for
five seconds, because it is the reason to trust the rest.

All footage is of real executions. Where a step is compressed, the edit is
disclosed on screen.

| time | what is on screen | what it proves |
| --- | --- | --- |
| 0:00 | The storefront with a broken price (`$NaN`) next to the backend's green CI | The problem is real and ordinary CI cannot see it |
| 0:18 | The candidate commit: `priceCents` renamed to `price`. `npm test` passes | The break is a normal refactor, not a planted bug |
| 0:30 | `probe_candidate` runs: four real HTTP probes, two fail, the observed body shows `price` where the contract requires `priceCents` | Detection is a request, not a diff guess |
| 0:45 | Omega graph: Scout classifies, Repair Engineer writes the instruction, the checkpoint after each superstep is visible in the log | Omega is the orchestrator, not a wrapper |
| 1:00 | Tirion, headless, in a worktree: `tirion --prompt ... --format result-json`. The patch appears | Tirion writes the code, at runtime |
| 1:20 | **Pull the plug.** Kill the worker mid-task. Restart. The log shows completed nodes skipped and the run resuming from its checkpoint | Durability is real |
| 1:40 | The consumer runs against the repaired build: `$49.99`. Existing tests pass | The repair works |
| 1:55 | The SonarQube gate for that exact commit, and the PR body carrying the same chain | The gate decided acceptance; it was not decoration |
| 2:10 | The six-hour GitHub Actions run: run id, start and end timestamps, the hash-chained log, the PR it opened | Third-party timestamp, unattended |
| 2:30 | `crash-test`: exit 137, one PR, recovery adopts it | The duplicate-PR window is handled |
| 2:40 | The morning report: verified, needs a decision, what went wrong, and the blocked item | Honest handover |
| 2:50 | End card: repository link | |

## The narration

**Open.** "This backend passed its tests. Last night it broke a customer's
storefront. Tonight, ContractKeeper finds the break, repairs it, proves the
repair, and stops if it cannot prove it."

**At the kill.** "The interesting failure is not the crash. It is the crash
between doing something in the world and writing it down."

**At the PR.** "It does not ask you to trust an agent. It gives you the evidence
to decide whether this deserves to be merged."

**Close.** "It opens the pull request and stops. The merge is still yours."
