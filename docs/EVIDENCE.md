# How to check the claims yourself

Nothing in this repository asks you to trust a summary. Each claim has an
artifact.

| claim | check it with |
| --- | --- |
| the workflow is a real Omega graph with a bounded loop | `npm test -- workflow` (runs Omega's own `validateAgentWorkflow`) |
| a restart does not repeat finished work | the `workflow.checkpointed` lines in `runs/<shift>.jsonl`: `completedNodes` grows, it never repeats |
| the run log was not edited | `npx tsx src/cli.ts verify-log --path runs/<shift>.jsonl` |
| no duplicate PR after a crash | `npx tsx src/cli.ts crash-test` |
| the acceptance policy fails closed | `npm test -- acceptance` (10 cases, each removing one piece of evidence) |
| the repair cannot edit the rules | `npm test -- diff` (protected paths, scope, size limits) |
| detection numbers | `npx tsx src/cli.ts benchmark`, then `benchmark/results/results.md` |
| the contract was frozen first | `contracts/FROZEN.sha256`, re-checked on every benchmark run |
| the morning report is not model-written | `src/reports/morning-report.ts` reads only the database and the log |

## What a judge should look for in the log

```
grep workflow.step.started runs/<shift>.jsonl | wc -l     # steps that ran
grep workflow.checkpointed  runs/<shift>.jsonl | tail -1  # where a resume would start
grep tirion.finished        runs/<shift>.jsonl            # every Tirion call, with exit code
grep publish.reconciled     runs/<shift>.jsonl            # recovery adopted a PR
grep shift.poll             runs/<shift>.jsonl | wc -l    # polls, including idle ones
```

An idle night shows many `shift.poll` lines with `found: 0`. That is what an
honest quiet night looks like.
