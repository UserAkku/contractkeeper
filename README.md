# ContractKeeper

**Your backend passed CI. Did it break your customers?**

ContractKeeper is a small crew of agents that works a boring, high-consequence
developer job overnight: find the API contract a release silently broke, repair
it through Tirion, verify the repair independently, gate it on SonarQube, and
open one pull request that carries its own evidence.

It never merges. It stops and hands you the decision.

**Repository: https://github.com/UserAkku/contractkeeper**

Built for **Night Shift** (WeMakeDevs × Sonar × Future AGI, 17–23 Dec 2026),
with Omega as the orchestration runtime, Tirion as the coding worker, and
SonarQube as the acceptance gate.

---

## The problem this exists for

A backend renames `priceCents` to `price`. Its own tests pass, because they test
the handler, not the contract. CI is green. The quality gate is green. And the
storefront that has been running for two years starts rendering `$NaN`.

```
  ordinary CI                    ContractKeeper
  -----------                    --------------
  build passed                   build passed
  tests passed                   tests passed
  gate passed                    gate passed
  consumer broken                consumer contract verified
```

The job is not "write code". The job is "establish whether existing consumers
still work, and prove it". That is why the interesting parts of this repository
are the acceptance policy and the evidence, not the prompts.

## What actually runs

```
ingest
  └─ probe_candidate      real HTTP against the candidate commit, frozen contract
      └─ scout            Omega agent: accidental break or deliberate change?
          └─ triage       branch: safe to repair?
              └─ engineer        Omega agent: the instruction Tirion will follow
                  └─ engineer_parse
                      └─ repair        Tirion, headless, in an isolated worktree
                          └─ regression    existing tests + consumer probes again
                              └─ sonar         gate for this exact commit
                                  └─ audit_packet
                                      └─ auditor     Omega agent: find the objection
                                          └─ acceptance  deterministic policy
                                              ├─ verified  → compose → publish → PR
                                              ├─ retryable → repair (max 2 passes)
                                              └─ blocked   → a human decides
```

Three agents, four tools, one graph. The model is asked only the three questions
that need a model: *classify*, *instruct*, *challenge*. Everything that can be
done by ordinary code (probing, tests, the gate, the diff policy, the PR) is
ordinary code.

### Why a fixed graph and not a free-form society

This job has known roles, known dependencies and a known acceptance policy.
Unpredictable agent collaboration is exactly what makes unattended code
maintenance hard to trust. Omega's durable workflow checkpoints give the thing
that matters here: after a crash, finished work does not run again, and the run
resumes at the first node that did not finish.

## The acceptance policy is the product

`src/verification/acceptance.ts`. Eight conditions, all evidence:

1. The original failure reproduces on the candidate.
2. The contract and the consumer probes still match their frozen hashes.
3. The consumer checks pass on the repaired build.
4. The existing test suite passes.
5. The diff stays in scope (no edits to the contract, the harness, the tests, CI).
6. **SonarQube's gate passed for this exact commit** — not an older analysis.
7. The evidence bundle is complete.
8. The Auditor found no objection.

Missing, failed or stale evidence means not verified. There is no code path that
turns "probably fine" into "verified", and the repair agent cannot edit any of
the files that decide it.

## Crash safety: the window that matters

GitHub can create a pull request, and the process can die before the PR number
is saved. A naive retry opens a second PR.

The publisher writes an intent row first, asks GitHub whether a PR already
exists for the deterministic branch `contractkeeper/<taskId>`, and only creates
one if it does not. A restart re-enters at the reconciliation step.

`npx tsx src/cli.ts crash-test` proves it, with a real process kill:

```
firstExit 137          the worker is killed right after GitHub created the PR
pullsAfterCrash 1      the PR exists
secondExit 0           a second worker starts and recovers
pullsAfterRecovery 1   it adopted PR #1 instead of opening another
```

## The benchmark, including the misses

`npx tsx src/cli.ts benchmark` runs a labelled corpus of ordinary commits
against the frozen contract. Contracts and labels were fixed before the run.

| measure | value |
| --- | --- |
| scenarios | 19 (10 labelled breaking, 9 labelled compatible) |
| true positives | 8 |
| false positives | 0 |
| true negatives | 9 |
| **false negatives** | **2** |
| precision | 100% |
| recall | 80% |

The two misses are the honest part, and they are the reason this is a narrow
tool rather than a general one:

- `B09-currency-semantics`: the field types are unchanged, but the currency
  changed from USD to EUR. A structural probe cannot see it.
- `B10-silent-pagination`: one product silently disappears from a list. Nothing
  in the contract forbids it, so only an assertion that counts items would catch
  it.

This is a small, disclosed corpus authored alongside the probe engine. It shows
what the detector does and does not catch. It is not evidence of production
reliability, and the repository says so wherever the numbers appear.

## The night shift

`npx tsx src/cli.ts shift --hours 6 --poll-seconds 600` polls a queue of release
candidates, runs the crew on new ones, resumes anything a crash interrupted, and
keeps logging while there is nothing to do. Idle polls are logged as idle.

- `.github/workflows/night-shift.yml` runs it for 5h40m inside one GitHub-hosted
  job (the platform caps a job at six hours), so the timestamp is third-party.
- `scripts/supervise.sh` restarts the worker if it dies; every restart lands in
  `runs/supervisor.log`.
- `runs/<shiftId>.jsonl` is append-only and hash-chained. `verify-log` checks it.

Every line carries `ts`, `shiftId`, `taskId`, `event`, `checkpointId` where one
applies, and the hash of the line before it.

## Run it

```bash
npm ci
cp .env.example .env          # fill in what you have; the crew reports what is missing

npx tsx src/cli.ts doctor     # what is configured, and what the crew can still do
npm test                      # 31 tests
npx tsx src/cli.ts crash-test # kill the worker in the PR window, prove one PR
npx tsx src/cli.ts benchmark  # the numbers above, regenerated
```

To work the demo regression end to end:

```bash
npx tsx src/cli.ts task --candidate <sha of demo/price-rename> --base main
npx tsx src/cli.ts report --shift <shiftId>
open runs/<shiftId>/morning-report.html
```

### Model wiring and what the free tiers actually allow

`CK_MODEL` is the primary model for the three agents; `CK_MODEL_FALLBACK` is
tried once, from the last checkpoint, when the primary answers with a rate
limit or quota error (logged as `model.fallback`). One key serves both Omega and
Tirion.

Measured on 19 Dec 2026 with a Groq free-tier key:

- **Omega's agents work.** The Scout classified the demo regression correctly
  (`safe-repair-candidate`, with the field and the evidence), and the Repair
  Engineer produced an instruction. Those prompts are small.
- **Tirion's coding turn does not fit.** Groq's free tier allows 7,000-8,000
  tokens per minute per model; Tirion's first request for this repository is
  about 11,600 tokens, so it stops with `rate_limit_exceeded` before editing
  anything. That is a limit of the free tier, not of the integration: the same
  call is the one a paid tier or another provider serves.

So the split is deliberate: **Gemini (`google:gemini-2.5-flash`) carries
Tirion's coding turn**, because its free tier serves a request of that size, and
**Groq stays as the documented fallback** for the smaller Omega turns. The crew
blocks rather than pretending when neither provider can answer: the run ends
`blocked` with every failed acceptance check listed, and the morning report says
which check failed and why.

### The SonarQube gate, and what "green" means here

The gate is read for one specific analysis: the one whose revision is the
repaired commit. The pipeline scans the repair worktree itself
(`SONAR_SCANNER_CMD`) with `sonar.scm.revision` pinned to that commit, then asks
`/api/qualitygates/project_status` about that analysis. No analysis for that
revision means no proof, and the task stays blocked. An older green result is
never reused for a newer patch.

Two honest caveats about the number this produces:

- It is Sonar's **new-code** gate. On the first analysis of this repository it
  passes (new reliability, security and maintainability ratings 1, 0% new
  duplication, 100% hotspots reviewed) while the project overall still carries
  18 vulnerabilities, 1 bug and 4 code smells, and an overall security rating of
  E. The gate says the repair introduced no new debt; it does not say the
  repository is clean.
- Coverage comes from Vitest's lcov report, which the scanner reads
  (`sonar.javascript.lcov.reportPaths`). `src/cli.ts` is excluded from the
  analysis: it is the process entry point, argument parsing and command dispatch
  with no policy of its own, exercised end to end by the crash test and by every
  live run. The gate and its 80% new-code threshold are untouched.
- The GitHub token the Publisher uses is a **fine-grained personal access
  token, scoped to this one repository (contents and pull requests) and expiring
  in 30 days**. It is a short-lived, single-repo credential on purpose: the
  least a bot needs to open one pull request, and nothing more.

### What it needs from you

| what | why | without it |
| --- | --- | --- |
| `CK_MODEL` + a key | the three agents, and the instruction Tirion follows | the crew probes, then blocks: it will not guess a classification |
| Tirion signed in (`tirion auth login`) | the actual code repair | repair cannot run |
| `GITHUB_TOKEN` (contents + pull-requests write, one repo, short expiry) | publish one PR | verification completes, publishing is skipped |
| `SONAR_TOKEN` + `SONAR_PROJECT_KEY` | the gate that decides acceptance | acceptance fails closed: no gate, no verified repair |

One model key serves both Omega and Tirion.

## What is real here, and what is not yet

A real keyless run is checked in at `docs/example-run/`: one shift, one blocked task, 27 log lines, chain verified. It is what the crew does when it cannot prove something, and it is the shape a night produces when the model key or the SonarQube project is missing: work is refused, not invented.

Real, and reproducible in this repository:

- the Omega graph, checkpoints and resume path (validated by Omega's own
  `validateAgentWorkflow`, exercised by a keyless run that correctly blocks)
- real HTTP consumer probes against a running build of a real commit
- the acceptance policy and its tests
- the crash test, with a real `SIGKILL`-equivalent exit in the PR window
- the benchmark numbers above
- the morning report, generated only from the database and the run log

Not yet, because it needs keys and an account that are not in this repository:

- a live Tirion repair against a real model
- a live SonarQube analysis and gate for a repaired commit
- the six-hour GitHub Actions run and its third-party timestamp
- the recorded three-minute demo

The repository does not pretend otherwise: `doctor` prints exactly which of
these are configured, and the morning report labels a keyless run as blocked
with the reason.

## Security boundary

- The repair runs in a git worktree with only the repository in it.
- Tirion runs with `--prompt-permission-mode fail-on-ask`, so an unattended run
  cannot approve its own permission requests.
- The repair may only touch `examples/catalog-api/`; anything else fails the
  scope check before any other evidence is read.
- The GitHub credential is a single-repository token. There is no merge path.
- The quality gate is read, never edited.

See `docs/SECURITY.md`.

## Licence

MIT. See `LICENSE`.
