# Run logs

Every shift writes one append-only JSONL file here, plus a morning report
directory.

- `<shiftId>.jsonl` — one JSON object per line, hash-chained (`prev` + `hash`).
  Verify with `npx tsx src/cli.ts verify-log --path runs/<shiftId>.jsonl`.
- `<shiftId>/morning-report.html` and `.md` — generated from the database and
  the log; no model writes any number in it.
- `supervisor.log` — the shell supervisor's restart history, kept separate so a
  restart is visible even if the worker died before it could log anything.

These files are produced by real runs. Nothing here is hand-written.
