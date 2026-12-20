#!/usr/bin/env bash
# A failed "Enable auto-merge" step (for example, a push after the checks
# read the head, so --match-head-commit refuses) turns auto-merge off, so an
# arm left by an earlier run does not stay on (hosted review of ci-workflows#24).
set -u
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
wf="$ROOT/.github/workflows/dependabot-auto-merge.yml"
off="$(awk -v name="      - name: Turn auto-merge off after a commit by anyone else" '
  index($0, name) == 1 { instep = 1; print; next }
  instep && /^      - name: / { exit }
  instep { print }
' "$wf")"
expect "disarm runs when enabling failed" 0 \
  "$(printf '%s' "$off" | grep -qF "always() && steps.enable.outcome == 'failure'"; echo $?)" "$off"
finish
