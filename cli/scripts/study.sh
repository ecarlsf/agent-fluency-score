#!/bin/bash
# Runs the whole frozen study (docs/HARNESS.md): sessions of 10 scheduled attempts, until every slot is valid.
# Safe to stop and start again: all state is in the records under runs/v2.
#
#   CLAUDE_CODE_OAUTH_TOKEN=... scripts/study.sh <tests-dir> <work-root>
#
# Exit code: 0 done or stopped with Ctrl-C, otherwise the runner's own code (it prints why).
set -uo pipefail
TAG=v2-freeze
SESSION_SIZE=10          # docs/DESIGN.md section 6
WAIT_SECONDS=${STUDY_WAIT_SECONDS:-600}

[ $# -eq 2 ] || { echo "usage: CLAUDE_CODE_OAUTH_TOKEN=... scripts/study.sh <tests-dir> <work-root>" >&2; exit 2; }
tests=$1 work=$2
cd "$(dirname "$0")/.." || exit 2
[ "$(git rev-parse HEAD)" = "$(git rev-parse -q --verify "$TAG^{commit}")" ] || { echo "Not starting: this checkout is not at the tag $TAG." >&2; exit 2; }
mkdir -p "$work" || exit 2

awake=(); command -v caffeinate >/dev/null && awake=(caffeinate -i)
schedule=../runs/v2/schedule.json
log="$work/study.log"
stopped=0
trap 'stopped=1' INT TERM

next() { node_modules/.bin/tsx scripts/analysis/schedule.ts next --schedule "$schedule" --runs ../runs/v2 --json | tail -1; }

while :; do
  before=$(next)
  case "$before" in *'"kind":"done"'*) echo "All 100 slots are valid. Commit runs/v2, then make the report (docs/ANALYSIS.md)."; exit 0 ;; esac
  # tee -i: Ctrl-C must not end the log while the runner closes the session.
  ${awake[@]+"${awake[@]}"} node_modules/.bin/tsx src/index.ts study --schedule "$schedule" --tests-dir "$tests" --work-root "$work" \
    --max-attempts "$SESSION_SIZE" 2>&1 | tee -i -a "$log"
  code=$?
  [ $code -eq 0 ] || exit $code
  [ $stopped -eq 0 ] || exit 0
  if [ "$(next)" = "$before" ]; then
    echo "Nothing ran: a usage window is full. Trying again in $((WAIT_SECONDS / 60)) minutes. Ctrl-C to stop."
    sleep "$WAIT_SECONDS"
    [ $stopped -eq 0 ] || exit 0
  fi
done
