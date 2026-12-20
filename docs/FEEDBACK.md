# Feedback on Tirion and Omega

Submitted with the Night Shift entry, 20 December 2026.

## Tirion

**What worked.** Headless execution in an isolated git worktree produced a real API compatibility repair that passed consumer probes, the existing test suite and SonarQube verification, and it came back as machine-readable JSON, which is what made it usable inside an agent loop.

**What broke.** Free-tier request limits stopped some coding turns before they started, and Tirion keeps its own provider configuration separate from the agent runtime, so it needed its own auth step. One invocation exited non-zero after writing its patch, and the exit code alone did not tell us whether the edit was complete.

**What's missing.** A preflight estimate of request size against the provider's limits, and a simpler machine-readable link from a coding session to its patch and to the SonarQube analysis of that patch.

## Omega

**What worked.** The fixed workflow graph carried three distinct agent roles with deterministic verification between them, and durable checkpoints meant a restart did not repeat finished work. The workflow events were enough to build a readable execution log without extra instrumentation.

**What broke.** Anything with an external side effect still needed reconciliation we wrote ourselves - a crash between creating a GitHub pull request and saving its number would have opened a second one, so the publisher writes an intent first and adopts an existing pull request on restart. Our first overnight run was cut short by the host's job limit, not by Omega.

**What's missing.** More end-to-end examples of crash recovery around external side effects, including durable publication, inspecting a checkpoint, and proving that completed work was skipped.
