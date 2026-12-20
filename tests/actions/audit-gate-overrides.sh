#!/usr/bin/env bash
# The audit-gate action's override warning step, run as written with the real
# node: it warns on a superseded or unneeded override and never fails the job
# (neibaur-labs/agent-ops#325).
set -u
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
action="$ROOT/.github/actions/audit-gate/action.yml"
step="$WORK/overrides.sh"
extract_step "$action" "Warn on superseded or unneeded overrides" > "$step"
[ -s "$step" ] && expect "override step exists" 0 0 "" || { expect "override step exists" 0 1 "no step named 'Warn on superseded or unneeded overrides'"; finish; exit 1; }
check="$ROOT/packages/checks/bin/override-check.mjs"

n=0
# run <name> <lockfile text or "none"> <check command> [must contain] [must not contain]
run() {
  n=$((n + 1)); local dir="$WORK/ov-$n" out got
  mkdir -p "$dir"
  [ "$2" = none ] || printf '%s\n' "$2" > "$dir/pnpm-lock.yaml"
  out="$(cd "$dir" && CHECK="$3" bash "$step" 2>&1)"; got=$?
  expect "$1" 0 "$got" "$out" "${4-}" "${5-}"
}

lock() { # <override lines> <package keys>
  printf "lockfileVersion: '9.0'\n\noverrides:\n%s\n\npackages:\n\n%s\n" "$1" "$2"
}

run "superseded range pin warns, does not fail" \
  "$(lock "  fast-uri@>=3.0.0 <3.1.5: 3.1.5
  'fast-uri@^3': 3.1.8" "  fast-uri@3.1.8:
    resolution: {integrity: sha512-fixture}")" "$check" \
  '::warning::Override "fast-uri@>=3.0.0 <3.1.5": "3.1.5" is superseded by "fast-uri@^3": "3.1.8"'
run "override for a package not in the lockfile warns" \
  "$(lock "  left-pad@<1.3.0: 1.3.0" "  right-pad@1.0.0:
    resolution: {integrity: sha512-fixture}")" "$check" \
  '::warning::Override "left-pad@<1.3.0": "1.3.0" names a package that is not in pnpm-lock.yaml'
run "clean overrides" \
  "$(lock "  minimatch@11.0.9: 11.0.13" "  minimatch@11.0.13:
    resolution: {integrity: sha512-fixture}")" "$check" \
  "Override check: no superseded or unneeded overrides." "::warning::"
run "no lockfile" none "$check" "Override check: no pnpm-lock.yaml" "::error::"
run "check command missing still passes, with a warning" \
  "$(lock "  a@<1.0.0: 1.0.0" "  a@1.0.0:")" "$WORK/does-not-exist.mjs" \
  "::warning::The override check could not run"

# Structure: the step runs before the gate, so a failing gate does not hide it.
w_at="$(grep -nF -- "    - name: Warn on superseded or unneeded overrides" "$action" | cut -d: -f1)"
g_at="$(grep -nF -- "    - name: Audit gate" "$action" | cut -d: -f1)"
expect "override step runs before the gate" 0 "$([ -n "$w_at" ] && [ -n "$g_at" ] && [ "$w_at" -lt "$g_at" ]; echo $?)" ""
expect "override step interpolates nothing into its script" 0 "$(grep -qF '${{' "$step"; echo $((1 - $?)))" ""
finish
