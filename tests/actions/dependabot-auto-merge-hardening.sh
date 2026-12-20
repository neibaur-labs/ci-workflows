#!/usr/bin/env bash
# Hardening of the foreign-commit guard (neibaur-labs/agent-ops#315), from
# the hosted review of ci-workflows#24: a commit whose author says Dependabot
# but that someone else committed does not arm; runs for one pull request do
# not overlap; turning auto-merge off either works or fails the job; and every
# push to the pull request starts a run.
set -u
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
wf="$ROOT/.github/workflows/dependabot-auto-merge.yml"

step_run() {
  awk -v name="      - name: $1" '
    index($0, name) == 1 { instep = 1; next }
    instep && /^      - name: / { exit }
    instep && /^        run: [|>]/ { inrun = 1; next }
    inrun && /^ {0,9}[^ ]/ { exit }
    inrun { sub(/\r$/, ""); sub(/^          /, ""); print }
  ' "$wf"
}
step_block() {
  awk -v name="      - name: $1" '
    index($0, name) == 1 { instep = 1; print; next }
    instep && /^      - name: / { exit }
    instep { print }
  ' "$wf"
}

COMMITTERS="Check that GitHub committed every commit"
DISARM="Turn auto-merge off after a commit by anyone else"

mkdir -p "$WORK/bin"
printf '%s\n' '#!/usr/bin/env bash' \
  'echo "$*" >> "$FAKE_LOG"' \
  'case "$*" in' \
  '  *"/pulls/"*"/commits"*) [ "${FAKE_FAIL:-}" = 1 ] && exit 1; printf "%s" "$FAKE_COMMITS" ;;' \
  '  "pr merge --disable-auto"*) exit "${FAKE_DISABLE:-0}" ;;' \
  '  "pr view"*) [ "${FAKE_VIEW:-}" = fail ] && exit 1; printf "%s\n" "$FAKE_VIEW" ;;' \
  '  *) exit 2 ;;' \
  'esac' > "$WORK/bin/gh"
chmod +x "$WORK/bin/gh"

# The committer check.
committers="$WORK/committers.sh"
step_run "$COMMITTERS" > "$committers"
expect "committer check step exists" 0 "$([ -s "$committers" ]; echo $?)" "no step named '$COMMITTERS'"

# commit <author login> <committer login or null> [sha]
commit() {
  local c='null'; [ "$2" = null ] || c="{\"login\":\"$2\"}"
  printf '{"sha":"%s","author":{"login":"%s"},"committer":%s,"commit":{"verification":{"verified":true}}}' \
    "${3:-aaaa}" "$1" "$c"
}
# many <count> : one page of <count> commits by Dependabot, committed by GitHub.
many() {
  local i out='['
  for ((i = 0; i < $1; i++)); do [ "$i" = 0 ] || out="$out,"; out="$out$(commit "$DB" web-flow)"; done
  printf '%s]' "$out"
}
DB='dependabot[bot]'
n=0
# check <name> <wanted exit> <wanted ok> <commits JSON pages> [fail] [sender] [event head]
check() {
  n=$((n + 1)); local tmp="$WORK/hc-$n" out got value
  mkdir -p "$tmp"; : > "$tmp/out"
  out="$(cd "$tmp" && PATH="$WORK/bin:$PATH" FAKE_LOG="$tmp/log" REPO=o/r PR_NUMBER=7 \
    SENDER="${6-$DB}" EVENT_HEAD="${7-aaaa}" FAKE_COMMITS="$4" FAKE_FAIL="${5-}" GITHUB_OUTPUT="$tmp/out" \
    bash "$committers" 2>&1)"; got=$?
  value="$(sed -n 's/^ok=//p' "$tmp/out")"
  HEAD_OUT="$(sed -n 's/^head=//p' "$tmp/out")"
  expect "$1" "$2" "$got" "$out"
  expect "$1 -> ok=$3" 0 "$([ "$value" = "$3" ] && echo 0 || echo 1)" "ok=$value"
}
check "Dependabot's commit, committed by GitHub" 0 true "[$(commit "$DB" web-flow)]"
check "Dependabot's commit, committed by Dependabot" 0 true "[$(commit "$DB" "$DB")]"
check "two pages, all committed by GitHub" 0 true "[$(commit "$DB" web-flow)][$(commit "$DB" web-flow)]"
check "Dependabot named as author, a person as committer" 0 false "[$(commit "$DB" web-flow),$(commit "$DB" neibaur)]"
check "a commit with no linked committer" 0 false "[$(commit "$DB" null)]"
check "no commits listed" 0 false "[]"
check "the commit listing fails" 1 "" "" 1
check "a person pushed, though every commit looks like Dependabot's" 0 false "[$(commit "$DB" web-flow)]" "" neibaur
check "250 commits, the most the listing returns" 0 false "$(many 250)"
check "the head is the last commit listed" 0 true "[$(commit "$DB" web-flow first)][$(commit "$DB" web-flow last)]" "" "$DB" last
expect "the check outputs the head it read" 0 "$([ "$HEAD_OUT" = last ]; echo $?)" "head=$HEAD_OUT"
check "a push after the run started: the listed head is not the event's" 0 false \
  "[$(commit "$DB" web-flow aaaa),$(commit "$DB" web-flow newer)]"

# The arm and disarm steps read the committer check.
enable_block="$(step_block "Enable auto-merge")"
expect "arming needs the committer check" 0 \
  "$(printf '%s' "$enable_block" | grep -qF "steps.committers.outputs.ok == 'true'"; echo $?)" "$enable_block"
expect "arming is pinned to the event's head" 0 \
  "$(printf '%s' "$enable_block" | grep -qF -- '--match-head-commit "$HEAD_SHA"' &&
     printf '%s' "$enable_block" | grep -qF 'HEAD_SHA: ${{ github.event.pull_request.head.sha }}'; echo $?)" "$enable_block"
expect "the committer check compares the listed head with the event's" 0 \
  "$(step_block "$COMMITTERS" | grep -qF 'EVENT_HEAD: ${{ github.event.pull_request.head.sha }}'; echo $?)" ""
expect "the committer check reads the event's sender" 0 \
  "$(step_block "$COMMITTERS" | grep -qF 'SENDER: ${{ github.event.sender.login }}'; echo $?)" ""
off_block="$(step_block "$DISARM")"
expect "disarm also runs when the committer check did not pass" 0 \
  "$(printf '%s' "$off_block" | grep -qF "steps.committers.outputs.ok != 'true'"; echo $?)" "$off_block"
expect "disarm also runs when the decision is not to arm" 0 \
  "$(printf '%s' "$off_block" | grep -qF "steps.decide.outputs.arm != 'true'"; echo $?)" "$off_block"
line_of() { grep -nF -- "      - name: $1" "$wf" | head -1 | cut -d: -f1; }
k_at="$(line_of "$COMMITTERS")"; m_at="$(line_of "Read Dependabot metadata")"
expect "committer check runs before the metadata step" 0 \
  "$([ -n "$k_at" ] && [ -n "$m_at" ] && [ "$k_at" -lt "$m_at" ]; echo $?)" "check at ${k_at:-none}, metadata at ${m_at:-none}"

# Turning auto-merge off either works or fails the job.
disarm="$WORK/disarm.sh"
step_run "$DISARM" > "$disarm"
# off <name> <wanted exit> <disable exit> <view output or fail>
off() {
  n=$((n + 1)); local tmp="$WORK/ho-$n" out got
  mkdir -p "$tmp"
  out="$(cd "$tmp" && PATH="$WORK/bin:$PATH" FAKE_LOG="$tmp/log" PR_URL=https://github.com/o/r/pull/7 \
    FAKE_DISABLE="$3" FAKE_VIEW="$4" bash "$disarm" 2>&1)"; got=$?
  expect "$1" "$2" "$got" "$out"
}
off "auto-merge turned off" 0 0 ""
off "it was already off" 0 1 true
off "it could not be turned off and is still on" 1 1 false
off "it could not be turned off and its state cannot be read" 1 1 fail

# Runs for one pull request do not overlap, and a running one is not cancelled.
job="$(awk '/^  enable-auto-merge:/ { injob = 1 } injob && /^    steps:/ { exit } injob { print }' "$wf")"
expect "the job has a concurrency group for the pull request" 0 \
  "$(printf '%s\n' "$job" | grep -qE '^      group: .*github\.event\.pull_request\.number'; echo $?)" "$job"
expect "a running job is not cancelled" 0 \
  "$(printf '%s\n' "$job" | grep -qE '^      cancel-in-progress: false$'; echo $?)" "$job"

# Every push to the pull request starts a run: no paths filter on the trigger.
trigger="$(awk '/^on:/ { on = 1; next } on && /^[^ ]/ { exit } on { print }' "$wf")"
expect "the pull_request trigger has no paths filter" 0 \
  "$(! printf '%s\n' "$trigger" | grep -qE '^ +paths:'; echo $?)" "$trigger"

for s in "$COMMITTERS" "$DISARM"; do
  run_text="$(step_run "$s")"
  expect "step '$s' interpolates nothing into its script" 0 \
    "$([ -n "$run_text" ] && ! printf '%s' "$run_text" | grep -qF '${{'; echo $?)" ""
done
finish
