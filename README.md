# ci-workflows

Shared GitHub Actions for the `neibaur-labs` and `neibaur` repositories:
security checks and the dependency advisory gate. One tested copy lives here,
and each repository calls it at a pinned commit.

This repository holds no secrets, credentials, or deployment configuration.

## Actions

### `security-scan`

Five checks, in one step of your own job:

- **Secret scan** with gitleaks over the full git history.
- **SAST** with Semgrep (`p/default`).
- **Forbidden patterns**: `eval(`, `new Function`, `child_process`,
  `dangerouslySetInnerHTML` under `apps`, `packages`, and `src`.
- **Invisible-payload scan**: zero-width and bidirectional-override characters.
- **Batch discipline**: in a pull request, a change to an existing test must be
  in its own commit, ahead of every implementation commit. New tests may
  arrive with new code.

```yaml
jobs:
  security:
    name: security
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@<sha>
        with: { fetch-depth: 0 }
      - uses: neibaur-labs/ci-workflows/.github/actions/security-scan@<sha>
```

The checkout needs `fetch-depth: 0`: the secret scan and batch discipline read
history.

### `audit-gate`

Fails a pull request that introduces a high or critical advisory. It runs
`pnpm audit` on the base branch and on the pull request and compares them.
Advisories already on the base branch are printed as warnings and do not
block. If `pnpm audit` returns no advisory data, it fails closed.

Before the gate, it warns, without failing, on two kinds of pnpm override in
`pnpm-lock.yaml`: an older pin on a range that overlaps a newer pin for the same
package (the older one can win and resolve an older version), and an override
for a package that is no longer in the lockfile. It reads the lockfile only and
stays silent on what it cannot read, such as `||` ranges and alias values.

```yaml
      - uses: pnpm/action-setup@<sha>
      - uses: actions/setup-node@<sha>
        with: { node-version: 22, cache: pnpm }
      - uses: neibaur-labs/ci-workflows/.github/actions/audit-gate@<sha>
```

It needs pnpm and Node 22.18 or later, and a checkout with `fetch-depth: 0`.

### `dependency-audit`

For a scheduled job. It audits the lockfile with pnpm and keeps one tracking
issue, "Dependency audit: open advisories", up to date:

- high and critical advisories, with a 7-day deadline;
- moderate and low advisories, with a 30-day target. No check is gated on them.

It comments again only when the set of open advisories changes, and says so
once when nothing is open any more. If `pnpm audit` returns no advisory data,
it fails closed.

```yaml
jobs:
  audit:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      issues: write
    steps:
      - uses: actions/checkout@<sha>
      - uses: pnpm/action-setup@<sha>
      - uses: actions/setup-node@<sha>
        with: { node-version: 22 }
      - uses: neibaur-labs/ci-workflows/.github/actions/dependency-audit@<sha>
```

## Reusable workflow

### `dependabot-auto-merge`

The one place that holds the logic for turning on GitHub auto-merge for
Dependabot pull requests. A repository calls it from a thin workflow. It arms a
pull request only when every one of these holds:

- Dependabot opened it, and every commit on it is Dependabot's, signed by
  GitHub and committed by GitHub or Dependabot, and Dependabot made the push
  that started the run. After a push by anyone else, it
  turns auto-merge off and leaves it off, and the job fails if it cannot;
- its ecosystem is in the `ecosystems` input: `npm`, `uv`, `maven` (default
  `npm`, so an existing caller does not change). Anything else, including
  `github-actions`, fails the run;
- every update is minor or patch (one major excludes the whole pull request) and
  every target version is a plain stable release, never a prerelease.

It then runs `gh pr merge --auto --squash`, so the required checks gate the
merge. The 7-day cooldown stays in each repository's `dependabot.yml`. The job
never reads or interpolates pull request text, and checks out no code.

```yaml
name: dependabot-auto-merge
on:
  pull_request:
permissions: {}
jobs:
  auto-merge:
    permissions: { contents: write, pull-requests: write }
    uses: neibaur-labs/ci-workflows/.github/workflows/dependabot-auto-merge.yml@<sha>
    with: { ecosystems: 'npm,uv' }
```

The trigger has no `paths` filter: a push by anyone else that changes any file
must start a run, or auto-merge armed earlier stays on. The job is skipped, and
not billed, on a pull request that Dependabot did not open; every Dependabot pull
request runs it, in any ecosystem. A run that decides not to arm, for example
after Dependabot's new push turned a minor into a major, turns auto-merge off,
even if the maintainer turned it on by hand; so does a run that someone other
than Dependabot started, such as a reopen, and a run whose attempt to arm failed
or was cancelled, whatever the reason. A push that starts no run (`[skip
ci]`, or a push made with a workflow's token) also starts no required check, so
the required checks keep it from merging. Runs for one pull
request do not overlap, so an older run cannot arm after a newer one turned
auto-merge off. An existing caller removes its `paths` filter when it moves to
this release. Arm `uv` or `maven`
only in a repository whose required checks run that language's tests
(`agent-ops` `GOVERNANCE.md` section 10). This repository also uses the file as
its own npm caller.

## Why actions and not reusable workflows

A job that calls a reusable workflow reports its check as
`caller / called job`. The repositories here are required to pass a check
named exactly `security`. A composite action runs as a step inside the
repository's own `security` job, so the check name does not change.
`dependabot-auto-merge` is not a required check, so it can be a reusable
workflow.

## Pinning

Reference an action by full commit SHA, never by branch. A change here then
reaches a repository only through a pull request that moves the SHA, which
Dependabot can open.

## How it is tested

- `packages/checks` is the decision logic of the audit gate, with unit tests
  (`pnpm test`).
- `tests/actions/` extracts each step's script from the `action.yml` files (and
  from the `dependabot-auto-merge` workflow) and runs that exact text against fixtures, including the cases that must fail.
  `bash tests/actions/run-all.sh` runs them; the gitleaks test needs Docker.
- The `security` job of this repository's own CI runs both actions from the
  checkout.

## Development

```sh
pnpm install --frozen-lockfile
pnpm validate
bash tests/actions/run-all.sh
```
