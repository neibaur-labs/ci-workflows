#!/usr/bin/env bash
# A push by anyone other than Dependabot to a Dependabot pull request keeps
# auto-merge off, and turns it off if it was on (neibaur-labs/agent-ops#315).
# Runs the commit check and the decision step of the dependabot-auto-merge
# workflow as written, with a stand-in gh that prints fixture commits.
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
# step_block <step name prefix> : prints the whole step, header lines included.
step_block() {
  awk -v name="      - name: $1" '
    index($0, name) == 1 { instep = 1; print; next }
    instep && /^      - name: / { exit }
    instep { print }
  ' "$wf"
}

check="$WORK/authors.sh"
step_run "Check that only Dependabot committed" > "$check"
decide="$WORK/decide.sh"
step_run "Decide whether to arm" > "$decide"
[ -s "$decide" ] || { echo "decide step not found"; exit 2; }

mkdir -p "$WORK/bin"
printf '%s\n' '#!/usr/bin/env bash' \
  '[ "${FAKE_FAIL:-}" = 1 ] && exit 1' \
  'case "$*" in' \
  '  *"/pulls/"*"/commits"*) printf "%s" "$FAKE_COMMITS" ;;' \
  '  *) exit 2 ;;' \
  'esac' > "$WORK/bin/gh"
chmod +x "$WORK/bin/gh"

# commit <author login> <verified true|false>
commit() { printf '{"author":{"login":"%s"},"commit":{"verification":{"verified":%s}}}' "$1" "$2"; }
DB='dependabot[bot]'

n=0
# check <name> <wanted exit> <wanted only_dependabot> <commits JSON pages> [fail]
check() {
  n=$((n + 1)); local tmp="$WORK/fc-$n" out got value
  mkdir -p "$tmp"; : > "$tmp/out"
  out="$(cd "$tmp" && PATH="$WORK/bin:$PATH" REPO=o/r PR_NUMBER=7 FAKE_COMMITS="$4" \
    FAKE_FAIL="${5-}" GITHUB_OUTPUT="$tmp/out" bash "$check" 2>&1)"; got=$?
  value="$(sed -n 's/^only_dependabot=//p' "$tmp/out")"
  expect "$1" "$2" "$got" "$out"
  expect "$1 -> only_dependabot=$3" 0 "$([ "$value" = "$3" ] && echo 0 || echo 1)" "only_dependabot=$value"
}

[ -s "$check" ] && expect "commit check step exists" 0 0 "" || expect "commit check step exists" 0 1 "no step named 'Check that only Dependabot committed'"
check "one Dependabot commit, signed" 0 true "[$(commit "$DB" true)]"
check "two Dependabot commits on two pages" 0 true "[$(commit "$DB" true)][$(commit "$DB" true)]"
check "an agent's fix after Dependabot's commit" 0 false "[$(commit "$DB" true),$(commit neibaur true)]"
check "a Dependabot-named commit that GitHub did not sign" 0 false "[$(commit "$DB" false)]"
check "a commit with no linked author" 0 false '[{"author":null,"commit":{"verification":{"verified":true}}}]'
check "no commits listed" 0 false "[]"
check "the commit listing fails" 1 "" "" 1

UP=version-update:semver
DEPS='[{"dependencyName":"a","updateType":"version-update:semver-minor","newVersion":"1.3.0"}]'
# decide <name> <ONLY_DEPENDABOT value or "unset"> <wanted arm>
decide() {
  n=$((n + 1)); local tmp="$WORK/fd-$n" out got arm
  mkdir -p "$tmp"; : > "$tmp/out"
  if [ "$2" = unset ]; then
    out="$(cd "$tmp" && ARMED=npm ECOSYSTEM=npm_and_yarn UPDATE_TYPE="$UP-minor" DEPS_JSON="$DEPS" \
      GITHUB_OUTPUT="$tmp/out" bash "$decide" 2>&1)"; got=$?
  else
    out="$(cd "$tmp" && ONLY_DEPENDABOT="$2" ARMED=npm ECOSYSTEM=npm_and_yarn UPDATE_TYPE="$UP-minor" \
      DEPS_JSON="$DEPS" GITHUB_OUTPUT="$tmp/out" bash "$decide" 2>&1)"; got=$?
  fi
  arm="$(sed -n 's/^arm=//p' "$tmp/out")"
  expect "$1" 0 "$got" "$out"
  expect "$1 -> arm=$3" 0 "$([ "$arm" = "$3" ] && echo 0 || echo 1)" "arm=$arm ($out)"
}
decide "only Dependabot's commits: arms" true true
decide "a commit by someone else: does not arm" false false
decide "commit check gave no answer: does not arm" "" false
decide "commit check never ran: does not arm" unset false

# Structure: the check feeds the decision, and a foreign commit disarms.
dec_block="$(step_block "Decide whether to arm")"
expect "decision reads the commit check" 0 \
  "$(printf '%s' "$dec_block" | grep -qF 'ONLY_DEPENDABOT: ${{ steps.authors.outputs.only_dependabot }}'; echo $?)" ""
chk_block="$(step_block "Check that only Dependabot committed")"
expect "commit check has id authors" 0 "$(printf '%s' "$chk_block" | grep -qE '^        id: authors$'; echo $?)" ""
off="$(step_block "Turn auto-merge off")"
expect "a disarm step exists" 0 "$([ -n "$off" ]; echo $?)" ""
expect "disarm runs unless the check confirmed only Dependabot's commits" 0 \
  "$(printf '%s' "$off" | grep -qF "if: always() && steps.authors.outputs.only_dependabot != 'true'"; echo $?)" ""
# fetch-metadata can fail on a pull request with someone else's commits, and a
# failed step skips the steps after it, so the check runs first.
line_of() { grep -nF -- "      - name: $1" "$wf" | head -1 | cut -d: -f1; }
c_at="$(line_of "Check that only Dependabot committed")"; m_at="$(line_of "Read Dependabot metadata")"
expect "commit check runs before the metadata step" 0 \
  "$([ -n "$c_at" ] && [ -n "$m_at" ] && [ "$c_at" -lt "$m_at" ]; echo $?)" "check at ${c_at:-none}, metadata at ${m_at:-none}"
expect "disarm uses --disable-auto" 0 "$(printf '%s' "$off" | grep -qF 'gh pr merge --disable-auto'; echo $?)" ""
for s in "Check that only Dependabot committed" "Turn auto-merge off"; do
  run_text="$(step_run "$s")"
  expect "step '$s' interpolates nothing into its script" 0 \
    "$([ -n "$run_text" ] && ! printf '%s' "$run_text" | grep -qF '${{'; echo $?)" ""
done
finish
