# Security boundary

## What the agents can touch

- The repair runs in a git worktree containing only this repository.
- Tirion runs with `--prompt-permission-mode fail-on-ask` and
  `--access workspace`: an unattended run cannot approve its own permission
  requests, and a request it cannot answer fails the step instead of hanging.
- `contracts/protected-paths.json` limits repairs to `examples/catalog-api/`.
  A patch that touches the contract, the probes, the tests, the CI config or the
  quality-gate configuration is rejected on scope, before any other evidence is
  read.
- `tests/` and `src/verification/` are protected for the same reason: an agent
  that can edit its own acceptance test can always pass.

## Credentials

| credential | scope | used for |
| --- | --- | --- |
| `GITHUB_TOKEN` | one repository, contents + pull requests | push the repair branch, open one PR |
| `SONAR_TOKEN` | read the quality gate of one project | acceptance |
| model key | the provider's API | the three agents, and Tirion's own provider |
| Tirion credentials | stored by Tirion in its own credential store | the coding worker |

No credential is written into the repository, the log, the evidence bundle or
the PR body. `.env` is gitignored; `.env.example` lists names only.

## What this does not do

- It does not merge. There is no merge call anywhere in the codebase.
- It does not change the SonarQube quality gate. It reads the result and fails
  closed when there is no result for the repaired commit.
- It does not run arbitrary public pull requests. It processes the queue it is
  given, from the repository it is configured with.
- It does not hide failures. A failed step, a timed-out Tirion run, a gate that
  never arrives, and an unparseable model answer all appear in the morning
  report under "What went wrong".
