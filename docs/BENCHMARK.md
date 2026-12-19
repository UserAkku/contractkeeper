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
| scenarios | 16 |
| valid | 16 |
| invalid | 0 |
| labelled breaking | 8 |
| labelled compatible | 8 |
| true positives | 8 |
| false positives | 0 |
| true negatives | 8 |
| false negatives | 0 |
| precision | 100% |
| recall | 100% |
| specificity | 100% |

These are the numbers in `benchmark/results/results.json`, and the per-scenario
table in `results.md` is generated from the same run. If the corpus changes, the
run is repeated and all three files change together.

### What this table does not measure

Two failure modes are known and are **not in the corpus**, so no figure above
includes them:

- **currency semantics.** `currency` changing from `USD` to `EUR` with every
  field name and type intact. A structural probe cannot see it; catching it needs
  a value-level expectation ("prices are in USD"), which this contract does not
  have.
- **silent pagination.** The list endpoint returning one product fewer, with
  every returned field correct. Only an assertion that counts items would catch
  it.

They are named here as the boundary of the tool: it verifies **structure and
consumer assertions**, not business semantics. They are not measured, so this
page does not claim a false-negative rate for them; adding them to the corpus
and publishing the result is the way to do that.

## Honest limits

- This corpus was written by the same person who wrote the probe engine. It
  demonstrates behaviour; it does not establish generalisation.
- 16 scenarios is a small denominator. Every ratio above moves by 6-12 points
  with a single scenario.
- The API under test is a disclosed sample, not a production service.

## The repair half

The numbers above are the detection half, which is deterministic and needs no
model. The repair half (does Tirion produce a patch that passes every acceptance
condition, and how often) needs a model key and a SonarQube project. The night shift in the README is
that half: one task, one verified repair, published as a pull request. It is not
a rate, because one sample is not a rate.
