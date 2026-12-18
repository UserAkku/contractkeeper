# Benchmark: method, numbers, and what they do not prove

## Method

- The contract (`contracts/released-contract.json`) and the consumer assertions
  (`contracts/consumer-scenarios.json`) are frozen before any run. Their SHA-256
  hashes are stored in `contracts/FROZEN.sha256` and
  `contracts/FROZEN-SCENARIOS.sha256`, and the benchmark re-checks them at the
  start of every run. If they changed, the run reports
  `contractsFrozenBeforeRun: false` and the numbers mean nothing.
- Each scenario applies one ordinary source change to the released catalog API
  at a fixed baseline commit, commits it, boots the API from that commit in its
  own worktree, and runs the consumer probes over real HTTP.
- Labels (`breaking` / `compatible`) were written with the scenarios, before the
  run, and are never edited to fit the result.
- A scenario whose mutation does not apply to the baseline is marked `invalid`
  and excluded from every denominator. The count of invalid scenarios is printed.

## Result (regenerate with `npx tsx src/cli.ts benchmark`)

Baseline commit and full per-scenario table: `benchmark/results/results.md`.

| measure | value |
| --- | --- |
| scenarios | 19 |
| valid | 19 |
| invalid | 0 |
| labelled breaking | 10 |
| labelled compatible | 9 |
| true positives | 8 |
| false positives | 0 |
| true negatives | 9 |
| false negatives | 2 |
| precision | 100% |
| recall | 80% |
| specificity | 100% |

### The two misses

**B09-currency-semantics.** `currency` changes from `USD` to `EUR`; every field
keeps its name and type. A structural contract probe cannot see this. Catching
it needs a value-level expectation ("prices are in USD"), which is a different
kind of contract.

**B10-silent-pagination.** The list endpoint starts returning two products
instead of three. The array is still non-empty and every field is correct, so
only an assertion that counts items would catch it.

Both are documented here rather than fixed by quietly adding assertions until
the score is 100%. They mark the boundary of what this tool is: it verifies
**structure and consumer assertions**, not business semantics.

## The repair half

The numbers above are the detection half, which is deterministic and needs no
model. The repair half (does Tirion produce a patch that passes every acceptance
condition, and how often) needs a model key and a SonarQube project, and is
reported separately once those exist. It is not estimated here.

## Honest limits

- This corpus was written by the same person who wrote the probe engine. It
  demonstrates behaviour; it does not establish generalisation.
- 19 scenarios is a small denominator. Every ratio above moves by 5-10 points
  with a single scenario.
- The API under test is a disclosed sample, not a production service.
