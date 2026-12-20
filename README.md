# ContractKeeper

[![CI](https://github.com/UserAkku/contractkeeper/actions/workflows/ci.yml/badge.svg)](https://github.com/UserAkku/contractkeeper/actions/workflows/ci.yml)
[![Quality gate](https://sonarcloud.io/api/project_badges/measure?project=UserAkku_contractkeeper&metric=alert_status)](https://sonarcloud.io/project/overview?id=UserAkku_contractkeeper)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
[![Demo](https://img.shields.io/badge/demo-2m%2056s-red.svg)](https://youtu.be/kk3NGWBlxTg)

All four are true and none of them is aspirational: the CI badge is the real
workflow, the Sonar badge is the live gate (it renders "quality gate passed"),
the licence badge points at LICENSE, and the demo badge links the hosted 2m 56s
video.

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

![The pull request the crew opened](docs/images/pr-4.png)
![SonarQube's gate on main, passing](docs/images/sonar-main-gate.png)

## Does it qualify? Six checks, six links

| What the rules ask for | Where the evidence is | State |
| --- | --- | --- |
| Public repo, open-source licence, README | [UserAkku/contractkeeper](https://github.com/UserAkku/contractkeeper) - MIT, created 18 Dec 2026, inside the window | met |
| SonarQube Cloud project, gate passing on main | [SonarCloud project](https://sonarcloud.io/project/overview?id=UserAkku_contractkeeper) | gate passed, all conditions |
| At least 6 hours unattended, with a log | [`runs/shift-50488602527.jsonl`](runs/shift-50488602527.jsonl) - 116 hash-chained lines, 6h 46m, GitHub's timestamps | met |
| Pull the plug: stop mid-job, restart, carry on | [`.github/workflows/crash-test.yml`](.github/workflows/crash-test.yml), [run 50540946375](https://github.com/UserAkku/contractkeeper/actions/runs/50540946375) | met: worker killed from outside, second worker resumed and adopted the same pull request |
| Demo video, 3 minutes or less | [2m 56s, unlisted](https://youtu.be/kk3NGWBlxTg) | met |
| Feedback form on Tirion and Omega | [`docs/FEEDBACK.md`](docs/FEEDBACK.md) | filled at submission |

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

`src/verification/acceptance.ts`. Nine conditions, all evidence:

1. The original failure reproduces on the candidate.
2. The contract and the consumer probes still match their frozen hashes.
3. The consumer checks pass on the repaired build.
4. The existing test suite passes.
5. The diff stays in scope (no edits to the contract, the harness, the tests, CI).
6. **SonarQube's gate passed for this exact commit** — not an older analysis.
7. The evidence bundle is complete.
8. The Auditor found no objection.
9. **The coding worker finished cleanly.** A non-zero Tirion exit is not
   accepted on its own, however good the patch looks: publication stops and the
   run says so. Only a human can override that, with
   `CK_ACCEPT_FAILED_TIRION=<taskId>`, and when they do the run log records
   `acceptance.human_override` naming the task and the setting.

Missing, failed or stale evidence means not verified. There is no code path that
turns "probably fine" into "verified", and the repair agent cannot edit any of
the files that decide it.

## Crash safety: the window that matters

GitHub can create a pull request, and the process can die before the PR number
is saved. A naive retry opens a second PR.

The publisher writes an intent row first, asks GitHub whether a PR already
exists for the deterministic branch `contractkeeper/<taskId>`, and only creates
one if it does not. A restart re-enters at the reconciliation step.

Two tests, and they are different tests.

`npx tsx src/cli.ts crash-test` is a **publisher test**: it kills a process in
the window between GitHub creating the pull request and the number reaching the
database, and proves the second process adopts that PR instead of opening
another.

`npx tsx src/cli.ts crash-test-omega` is the **recovery test**, and it kills the
whole worker, not just the publisher: the real workflow runs in a child process
against a throwaway bare repository and a local GitHub double, the child is
killed from the outside the instant the pull request exists, and a second worker
starts against the same database. It has to resume from the checkpoint, skip
every node that already completed, adopt that pull request and leave exactly
one. It needs a model key and a SonarQube token, so it runs as a dispatchable
job ([`.github/workflows/crash-test.yml`](.github/workflows/crash-test.yml))
rather than in CI on every push. Its last run:
[50540946375](https://github.com/UserAkku/contractkeeper/actions/runs/50540946375),
`ok: true`, `firstExit 137`, `pullsAfterCrash 1`, `pullsAfterRecovery 1`,
`resumedRuns 1`, `probeNodesExecuted 1`, `publishNodesExecuted 2`.

The publisher test, with a real process kill:

```
firstExit 137          the worker is killed right after GitHub created the PR
pullsAfterCrash 1      the PR exists
secondExit 0           a second worker starts and recovers
pullsAfterRecovery 1   it adopted PR #1 instead of opening another
```

## The benchmark

`npx tsx src/cli.ts benchmark` runs a labelled corpus of ordinary commits
against the frozen contract. Contracts and labels were fixed before the run.

| measure | value |
| --- | --- |
| scenarios | 16 (8 labelled breaking, 8 labelled compatible) |
| true positives | 8 |
| false positives | 0 |
| true negatives | 8 |
| false negatives | 0 |
| precision | 100% |
| recall | 100% |

Every one of those figures is a count from `benchmark/results/results.json`,
which `benchmark/results/results.md` prints as a per-scenario table. There is no
second source for them.

100% recall on this corpus is not a claim that the detector cannot miss. It is
16 scenarios, authored alongside the probe engine, and two failure modes we know
it does not catch are **not in the corpus**, so they are not in any number above:

- a currency changing from USD to EUR with every field name and type intact: a
  structural probe cannot see it, and no value-level expectation is written;
- a list endpoint returning one product fewer, with every returned field
  correct: only an assertion that counts items would catch it.

They are listed here because they mark the edge of the tool, not because they
were measured. Adding them to the corpus and publishing the resulting
false-negative rate is the honest way to put them in the table, and that is not
done yet. Until it is, the table says nothing about them.

This is a small, disclosed corpus. It shows what the detector does and does not
catch. It is not evidence of production reliability, and the repository says so
wherever the numbers appear.

**A known limit of the remediation cycle, found by running it.** A correction
cannot cover the lines it adds. The worker is forbidden from editing `tests/`
and `contracts/`, so the only tests that can cover a correction are the ones
already in the tree; a correction to code the suite does not exercise will show
`new_coverage` at or near zero, and the gate is right to refuse it. The
demonstration runs also showed a correction to code the suite *does* exercise
coming back with zero coverage as well, which was the scan not being handed the
report it had just produced. That is fixed - the path is on the command line now
- but it has not been proven by another run. A worker allowed to propose tests a human
reviews, or a gate that does not measure coverage on corrections, are the two
ways out of the first; neither is in place.

## The night shift

`npx tsx src/cli.ts shift --hours 6 --poll-seconds 600` polls a queue of release
candidates, runs the crew on new ones, resumes anything a crash interrupted, and
keeps logging while there is nothing to do. Idle polls are logged as idle.

- `.github/workflows/night-shift.yml` runs it for 6h36m as two sequential jobs
  that are one shift: same `CK_SHIFT_ID`, same database, same hash-chained log
  (the second job downloads the first job's `runs/` and resumes the chain from
  its last line). A single GitHub-hosted job cannot exceed six hours, so the
  rules' "at least six hours in a row" needs the two legs; the timestamps are
  still GitHub's, not ours.
- **This is the run that satisfies the six-hour rule**:
  [run 50488602527](https://github.com/UserAkku/contractkeeper/actions/runs/50488602527),
  19 December 2026. One continuous shift, 6h 45m 39s of shift time across the two
  legs, GitHub's own timestamps throughout. 41 polls, 40 of them idle, one task,
  one verified repair published as [PR #3](https://github.com/UserAkku/contractkeeper/pull/3),
  116 log lines, `verify-log` says `{"ok": true, "lines": 116}`. The log, the
  morning report and the supervisor log are committed at
  `runs/shift-50488602527/`. The shift is longer than 6h36m because the loop
  sleeps ten minutes between polls, so a leg can finish up to one interval past
  its deadline.
- The first attempt, [run 50433377308](https://github.com/UserAkku/contractkeeper/actions/runs/50433377308),
  ended short at 5h 54m 44s: a single job cannot exceed six hours, and the
  workflow at that point had one leg. Its log is kept at
  `runs/shift-50433377308.jsonl` as the history.
- `scripts/supervise.sh` restarts the worker if it dies; every restart lands in
  `runs/supervisor.log`.
- `runs/<shiftId>.jsonl` is append-only and hash-chained. `verify-log` checks it.

SonarQube Cloud project:
https://sonarcloud.io/project/overview?id=UserAkku_contractkeeper

Every line carries `ts`, `shiftId`, `taskId`, `event`, `checkpointId` where one
applies, and the hash of the line before it.

## Run it

```bash
npm ci
cp .env.example .env          # fill in what you have; the crew reports what is missing

npx tsx src/cli.ts doctor     # what is configured, and what the crew can still do
npm test                      # 152 tests
npx tsx src/cli.ts crash-test       # kill the publisher in the PR window, prove one PR
npx tsx src/cli.ts crash-test-omega # kill the whole worker, prove the resume
npx tsx src/cli.ts benchmark  # the numbers above, regenerated
```

To work the demo regression end to end:

```bash
# the demo candidate is branch demo/price-rename-2 at e646fa1f, off main
npx tsx src/cli.ts task --candidate e646fa1f7464a03e10e6d08d727f0b469c7262d6 --base dfb91efa006db7f3e49bd3ffedd9a7b0226a9cbb
npx tsx src/cli.ts report --shift shift-20261219T005637
open runs/shift-20261219T005637/morning-report.html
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
  analysis because it is the process entry point: argument parsing and command
  dispatch, no policy of its own. The crash test and every live run exercise it
  end to end. The gate and its 80% new-code threshold are untouched.
- The GitHub token the Publisher uses is a **fine-grained personal access
  token, scoped to this one repository (contents and pull requests) and expiring
  in 30 days**. It is a short-lived, single-repo credential on purpose: the
  least a bot needs to open one pull request, and nothing more.

### When the gate fails, the gate is the work: four runs against the gate, and what each one taught

| Run | What it attempted | What the product did | What it produced |
| --- | --- | --- | --- |
| the failure that actually happened | the gate failed `f85494c` on `new_reliability_rating` 4 - one CRITICAL `typescript:S2871` on a sort in `src/verification/remediation.ts` | the planner read the finding and handed it to the worker; the scope check refused the commit before a single test ran, because `src/verification/` is protected | nothing published. The human fix `b2c3be6` shipped instead, and the refusal became a rule: the paths a correction may touch come from the contract, never from the worker |
| [50563180859](https://github.com/UserAkku/contractkeeper/actions/runs/50563180859) | two real findings inside repairable paths, `typescript:S8786` and `typescript:S9383` in `examples/catalog-api/server.ts` | worker produced `54ad778`; probes passed, suite exited 0, the corrected commit was scanned | gate ERROR on `new_coverage` 0.0 and `new_reliability_rating` 4 (analysis `67b1d04b`); the pull request body carried both analyses, the failing one and the corrected one |
| [50563869407](https://github.com/UserAkku/contractkeeper/actions/runs/50563869407) | the one finding whose fix lands in tested code, `typescript:S8786` in `startCatalogServer` | the correct patch was in hand, then the worker stopped to ask permission to edit `.git/config` - the worktree had no git identity | nothing published; fixed by `ensureBranchWorktree` setting an identity |
| [50564454713](https://github.com/UserAkku/contractkeeper/actions/runs/50564454713) | the same finding, after that fix | correction `5fdb30d`, probes ok, suite exit 0, fresh analysis `ce3ee1e5`, gate read | gate ERROR on the same pair, which disproved the second run's explanation; the coverage report was being produced in the corrected worktree and the scanner now names it on the command line |

A failing gate used to end the task. Now it starts a second, narrower round: the
analysis's open findings in the new code period are read
(`/api/issues/search`), the planner decides whether a correction is even allowed
(the findings must point inside the paths a correction may touch, and the
attempt budget must not be spent), and the coding worker is handed an
instruction that names the rule, the file and the line for each finding. Its
commit is then put through the same probes and the same suite, scanned again,
and the gate is read for the new commit. Both analyses go into the pull request
body, the one that failed and the one for the commit that was published.

The decision is a pure function and the sequence takes every external step as an
injected function, so both are tested with fakes rather than argued about:
`src/verification/remediation.ts` and `src/verification/cycle.ts`. The worker
gets one remediation attempt per task, and the paths it may touch are the
planner's, not the worker's, to choose.

**The run, against the failure that happened.** On the night this was built the
gate failed commit `f85494c` on `new_reliability_rating` 4 against a threshold of
1: one CRITICAL `typescript:S2871` on a sort in `src/verification/remediation.ts`.
The cycle was run against that analysis
(`df28c681-9629-40be-963b-82fff9929a72`) rather than breaking `main` to
manufacture a failure, in a dispatched job whose log is the record. The planner
handed the worker the finding, the worker produced a commit, and the scope check
refused it before a single test or probe ran, because `src/verification/` is on
the contract's protected list: the worker does not get to edit the files that
decide whether its own work is accepted. Nothing was published. The fix that
actually shipped is the one a human made, `b2c3be6`, and it is one comparator.
That refusal is now built into the planner as well - the paths a correction may
touch come from the contract's repairable list, never from a wider one.

**The second run, where the correction stayed inside the paths it may touch.**
Run [50563180859](https://github.com/UserAkku/contractkeeper/actions/runs/50563180859),
the same cycle, labelled: the planner was handed the project's open findings
inside the contract's repairable paths - two real ones in
`examples/catalog-api/server.ts`, `typescript:S8786` and `typescript:S9383` - and
the worker's worktree was today's `main`. The worker produced commit `54ad778`,
the probes passed, the suite exited 0, the coverage report was produced for the
corrected tree, the corrected commit was scanned, and the gate came back
**ERROR** on `new_coverage` 0.0 and `new_reliability_rating` 4, analysis
`67b1d04b-3f03-4aca-976f-ac2c4be459f6`. The reason is the correction itself: it
adds four lines inside the `if (entry && ...)` block that only runs when the
file is executed as a script, and no test executes that block, so the new lines
are uncovered and a `process.exit` in new code trips a reliability rule. The
worker is not allowed to edit tests, so it could not have covered them. Nothing
was published, and the pull request body it composed carries both analyses, the
failing one and the corrected one, with the corrected one still red:

```
## SonarQube analyses
- before: gate ERROR at f85494c (analysis df28c681-9629-40be-963b-82fff9929a72) - [dashboard](...)
- after: gate ERROR at 54ad778 (analysis 67b1d04b-3f03-4aca-976f-ac2c4be459f6) - [dashboard](...)
```

**The third and fourth runs, against the one finding whose fix lands in tested
code.** `typescript:S8786` in `startCatalogServer`, the regex the catalog tests
already exercise. The third
([50563869407](https://github.com/UserAkku/contractkeeper/actions/runs/50563869407))
died with a correct patch in hand because the worker stopped to ask permission
to edit `.git/config`: a worktree with no git identity. Fixed -
`ensureBranchWorktree` sets one now. The fourth
([50564454713](https://github.com/UserAkku/contractkeeper/actions/runs/50564454713))
ran every step: correction `5fdb30d`, probes ok, suite exit 0, fresh analysis
`ce3ee1e5-636f-4a96-bdf1-6a61f3fb5917`, gate **ERROR** on `new_coverage` 0.0 and
`new_reliability_rating` 4 - the same pair as the second run, this time for a
correction to lines the suite does exercise.

That makes the second run's explanation wrong, and it is worth saying so: the
coverage report is produced in the corrected worktree and the scanner runs after
it, but the correction's analysis carried no coverage data for the corrected
lines, so the gate measured zero. The scan was relying on
`sonar-project.properties` being found to read the report; it now names
`-Dsonar.javascript.lcov.reportPaths=coverage/lcov.info` on the command line as
well, so the scan no longer depends on that file being located, and the whole
scanner output is kept next to the evidence instead of only its last 4000
characters, because the coverage sensor's own lines are thousands of characters
above the end. `tests/sonar-scan-args.test.ts` pins the arguments. The cycle has
not been re-run since that fix; what is written here is the history up to it,
not a claim about what a fifth run would show.

Two runs, one cycle. The first shows it refusing a worker that reached for the
files that judge it. The second shows it accepting a correction that stayed
inside its paths, re-running the probes and the suite, asking the gate again,
and reporting the gate's answer even when that answer is no. A correction to
code no test exercises cannot pass a coverage gate, and the cycle says so
instead of publishing it.

**A worked example, from this repository.** The first version of
`src/verification/remediation.ts` sorted the files a correction may touch with
the default array sort. Sonar's gate failed the commit on
`new_reliability_rating` 4 against a threshold of 1: one **CRITICAL** bug,
`typescript:S2871`, on that line - the default comparator sorts by UTF-16 code
unit, so `src/Z.ts` would come before `src/a.ts` and the instruction would list
the files in an order no reader expects. The fix is one comparator,
`(a, b) => a.localeCompare(b)`, and a comment saying why it is not the default.
The gate caught the code that implements the gate, on the commit that added it,
and the next analysis went green: new coverage 87.8%, all six conditions OK.

### What it needs from you

| what | why | without it |
| --- | --- | --- |
| `CK_MODEL` + a key | the three agents, and the instruction Tirion follows | the crew probes, then blocks: it will not guess a classification |
| Tirion signed in (`tirion auth login`) | the actual code repair | repair cannot run |
| `GITHUB_TOKEN` (contents + pull-requests write, one repo, short expiry) | publish one PR | verification completes, publishing is skipped |
| `SONAR_TOKEN` + `SONAR_PROJECT_KEY` | the gate that decides acceptance | acceptance fails closed: no gate, no verified repair |

One model key serves both Omega and Tirion.

## What is real here

Everything below was produced by this repository, on a real model, against a real
SonarQube project and a real GitHub repository. Links, not adjectives.

- **A live repair, end to end.** Tirion wrote the patch, the probes flipped, the
  gate was read for the repaired commit, the auditor found no objection, and the
  publisher opened [PR #1](https://github.com/UserAkku/contractkeeper/pull/1):
  nine of nine, gate OK for `25b86244f9d6`, one file changed.
- **An unattended overnight run, over six hours in one shift.**
  [Run 50488602527](https://github.com/UserAkku/contractkeeper/actions/runs/50488602527):
  6h 45m 39s across two chained legs of one shift, 41 polls, 40 idle, one task,
  one verified repair published as [PR #3](https://github.com/UserAkku/contractkeeper/pull/3),
  116 log lines, `verify-log` says `{"ok": true, "lines": 116}`. The log and the
  morning report are committed at `runs/shift-50488602527/`. The first attempt,
  [run 50433377308](https://github.com/UserAkku/contractkeeper/actions/runs/50433377308),
  ended short at 5h 54m 44s and is kept as the history that led to the chained
  workflow.
- **A live SonarQube analysis and gate** for each repaired commit, in
  [the project](https://sonarcloud.io/project/overview?id=UserAkku_contractkeeper),
  plus the same scan and gate in CI on every push.
- **The recorded three-minute demo** ([youtu.be/kk3NGWBlxTg](https://youtu.be/kk3NGWBlxTg)),
  taken from the run that opened PR #4: every beat is real output, the repair
  beat is real time and cut, with both timestamps on every cut and a line on
  screen saying it is rendered from the run log.
- The Omega graph, its checkpoints and its resume path; real HTTP consumer
  probes against a running build; the acceptance policy and its tests; the crash
  test with a real process kill; the benchmark numbers above; the morning
  report, generated only from the database and the run log.

What the repository still does not claim: the gate is Sonar's new-code gate, so
it says the repair introduced no new debt, not that the repository is clean. The
benchmark is a small disclosed corpus, and its two misses are named above.

## Security boundary

- The repair runs in a git worktree with only the repository in it.
- Tirion runs with `--prompt-permission-mode fail-on-ask`, so an unattended run
  cannot approve its own permission requests.
- The repair may only touch `examples/catalog-api/`; anything else fails the
  scope check before any other evidence is read.
- The GitHub credential is a single-repository token. There is no merge path.
- The quality gate is read, never edited.

See `docs/SECURITY.md`.

## AI tools used

- **Omega** (`@future-agi/omega-core`) orchestrates the three agents and their
  durable checkpoints.
- **Tirion** is the coding agent that writes the repair, run headless in a
  worktree.
- **Google Gemini 3.5 Flash Lite** on the free tier is the model behind the
  agents and behind Tirion.
- **Groq `openai/gpt-oss-120b`** is the configured fallback, used only when the
  primary answers with a rate limit or quota error.
- **SonarQube Cloud** is the acceptance gate, not an AI tool, and it is named
  here so the list is complete.
- The repository itself was written with an AI coding assistant working in the
  editor under my direction. It wrote the code, the tests and most of the prose;
  I set the design, made every decision about what the product does, and reviewed
  each change. Every number and claim in this README was checked against a run
  log, an artifact or an API response before it was written down, and where the
  data disagreed with the text the text was corrected - the benchmark table and
  the acceptance count both changed that way.

## Licence

MIT. See `LICENSE`.
