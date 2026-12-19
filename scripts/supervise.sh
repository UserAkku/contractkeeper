#!/usr/bin/env bash
# Keep the night shift alive.
#
# Runs the worker in a loop. If it dies (crash, OOM, killed process), this logs
# the exit and starts it again, and the worker resumes from its last checkpoint.
# Every restart is written to runs/supervisor.log with a timestamp, so the
# restart history is a separate artifact from the hash-chained run log.
set -uo pipefail
cd "$(dirname "$0")/.."

HOURS="${CK_HOURS:-6}"
POLL="${CK_POLL_SECONDS:-600}"
SHIFT="${CK_SHIFT_ID:-shift-$(date -u +%Y%m%dT%H%M%S)}"
LOG_DIR="${CK_LOG_DIR:-./runs}"
mkdir -p "$LOG_DIR"

attempt=0
while true; do
  attempt=$((attempt + 1))
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) supervisor: starting worker (attempt $attempt) shift=$SHIFT" >> "$LOG_DIR/supervisor.log"
  CK_SHIFT_ID="$SHIFT" CK_HOURS="$HOURS" CK_POLL_SECONDS="$POLL" npx tsx src/cli.ts shift "$@"
  code=$?
  echo "$(date -u +%Y-%m-%dT%H:%M:%SZ) supervisor: worker exited with $code" >> "$LOG_DIR/supervisor.log"
  if [ "$code" -eq 0 ]; then
    break
  fi
  sleep 5
done
