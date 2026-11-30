# Agent Instructions

> **Infra One's review gate runs a fork, not this package.** allocator-one's
> review gate, `/rcl` and `/rcl-converge` run `infraone rcl`, harness-cli's
> fork of this code in `src/rcl/`. Make a change meant for the gate there
> first and file it on Harness team `CLI`. Cherry-pick it here only when npm
> `rcl` needs it too, following harness-cli's `src/rcl/FORK.md`.

This project uses **bd** (beads) for issue tracking. Run `bd prime` for full workflow context.

> **Architecture in one line:** Issues live in a local Dolt database
> (`.beads/dolt/`); cross-machine sync uses `bd dolt push/pull` (a
> git-compatible protocol), stored under `refs/dolt/data` on your git
> remote — separate from `refs/heads/*` where your code lives.
> `.beads/issues.jsonl` is a passive export, not the wire protocol.
>
> See [SYNC_CONCEPTS.md](https://github.com/gastownhall/beads/blob/main/docs/SYNC_CONCEPTS.md)
> for the one-screen overview and anti-patterns (don't treat JSONL as the
> source of truth; don't `bd import` during normal operation; don't
> reach for third-party Dolt hosting before trying the default).

## Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work atomically
bd close <id>         # Complete work
bd dolt push          # Push beads data to remote
```

## Non-Interactive Shell Commands

**ALWAYS use non-interactive flags** with file operations to avoid hanging on confirmation prompts.

Shell commands like `cp`, `mv`, and `rm` may be aliased to include `-i` (interactive) mode on some systems, causing the agent to hang indefinitely waiting for y/n input.

**Use these forms instead:**
```bash
# Force overwrite without prompting
cp -f source dest           # NOT: cp source dest
mv -f source dest           # NOT: mv source dest
rm -f file                  # NOT: rm file

# For recursive operations
rm -rf directory            # NOT: rm -r directory
cp -rf source dest          # NOT: cp -r source dest
```

**Other commands that may prompt:**
- `scp` - use `-o BatchMode=yes` for non-interactive
- `ssh` - use `-o BatchMode=yes` to fail instead of prompting
- `apt-get` - use `-y` flag
- `brew` - use `HOMEBREW_NO_AUTO_UPDATE=1` env var

## Build & Test

```bash
npm ci
npm run lint
npm run build
npm test
npm pack --dry-run
```

## Release

`@allocator-one/rcl` publishes to npm through `.github/workflows/release.yml`.
The package trusts that exact GitHub Actions workflow through OIDC, so no
long-lived npm token belongs in this repository. It published as
`review-council` through 4.4.19 and under both names in 4.5.0, while
consumers moved (epic RCL-169); the former name is deprecated and gets no new
versions. Both declare the `rcl` executable, so npm will not install one
over the other; installers remove `review-council` first.

1. Bump `package.json`, `package-lock.json`, and `CHANGELOG.md` on a branch.
2. Validate and merge the protected PR with green `ci`.
3. Create annotated tag `vX.Y.Z` on the merge commit, never the pre-merge
   branch tip, and push the tag. GitHub rulesets restrict `v*` creation to
   organization owners and repository Maintainers, and prevent tag updates
   and deletions. Releasers need no npm account: the workflow publishes
   through OIDC. To let someone release, give them the Maintain role on the
   repository; nothing else is required.
4. Monitor the Release workflow, then verify npm's exact version and dist-tag
   for `@allocator-one/rcl`, and reinstall the published CLI before checking
   `rcl --version`.
5. Confirm the GitHub Release `vX.Y.Z` exists with the CHANGELOG notes and the
   tarball attached (`gh release view vX.Y.Z`). The workflow creates it; if
   that job failed, create it by hand from `node scripts/release-notes.mjs`.

The tarball carries an `npm-shrinkwrap.json` that pins every production
dependency by version and integrity hash. `npm pack` generates it from
`package-lock.json` in `prepack` (`scripts/build-shrinkwrap.mjs`, which drops
development packages) and removes it in `postpack`, so the repository keeps
`package-lock.json` as its only lockfile and the release job refuses a
tarball without it. The file is git-ignored; if a pack fails before `postpack`
runs, delete the leftover `npm-shrinkwrap.json`, because `npm ci` would prefer
it over `package-lock.json` and fail on the missing devDependencies. npm applies it to installs from the registry
(`npm install -g @allocator-one/rcl`); it does not apply a shrinkwrap when
the spec is a local tarball file, so such an installer has to extract the
tarball and run `npm install --omit=dev --ignore-scripts` in it (`npm ci` refuses,
because the shrinkwrap leaves out the devDependencies `package.json` lists).

The workflow accepts stable annotated tags only when their commit is on
`main` and the tag matches `package.json`. A tokenless job reruns lint, build,
and tests and creates the package tarball. A separate minimal job receives only
the tarball and publishes it with npm trusted publishing and provenance,
skipping a version npm already holds with identical bytes so a failed release
can be re-run; npm install and package lifecycle scripts never receive OIDC
publishing authority.
A final job, after publish, creates the GitHub Release for the tag with notes
extracted from the matching `CHANGELOG.md` section and the tarball attached.
Every `CHANGELOG.md` release needs a `## X.Y.Z` heading or that job fails.

## Skill distribution

`skills/src/rcl.md` and `skills/src/rcl-converge.md` are the only sources for
the `rcl` and `rcl-converge` skills. `npm run build:skills` renders this
repository's own copies under `.claude/`, `.agents/` and `.codex/`; `npm test`
fails when they drift. Mark text that only applies inside this repository (its
own quality gates, dogfooding the working tree) with `{{#source}}…{{/source}}`
and give consumers repository-neutral wording in `{{#vendored}}…{{/vendored}}`.

After every successful **Release**, `.github/workflows/sync-skills.yml` renders
the vendored copies from the released tag and runs `scripts/sync-skills.mjs`,
which opens or updates one `rcl-skill-sync` pull request in every repository in
`skills/consumers.json`. **That list is empty today.** Since CLI-171 the Infra
One repositories (harness-cli, infra-one-ios, browser-extension,
infraone-signal-capture, docs-infra-one) vendor the `/rcl` and `/rcl-converge`
skills from the infraone fork (allocator-one/harness-cli,
`scripts/vendor-skills.mjs`), whose text differs from this repository's:
a sync PR from here would overwrite it (RCL-257). allocator-one keeps its own,
repository-specific lineage and is not a consumer either. With no consumers
the workflow reads the list, says "No consumers configured", mints no token and
succeeds.

The mechanism stays for an outside consumer that may be added later. It needs a
GitHub App with Contents and Pull requests write access, installed on exactly
the consumer repositories: its client ID in the `RCL_SKILL_SYNC_APP_ID`
variable and its private key in the `RCL_SKILL_SYNC_APP_PRIVATE_KEY` secret.
To add a consumer, add it to `skills/consumers.json` (it must be an `allocator-one/` repository, since the app token is minted for that organization only; the workflow derives the
app token's `repositories` from that file, so there is no second list) and to the
app installation. The skill directories in a consumer belong to the sync: their
own review rules go in their `AGENTS.md` or `CLAUDE.md`. To resync by hand,
dispatch the workflow with a released tag (a tag older than the consumer-less
workflow lacks `--print-repositories`, so it fails closed), or run
`GH_TOKEN=… node scripts/sync-skills.mjs --ref vX.Y.Z [--only owner/repo] [--dry-run]`
from a checkout of that tag.

## Release announcements

`.github/workflows/notify-release.yml` follows successful `Release` runs and
asks the production Ori agent to summarize the published version in
`#infra-one-releases`. Publishing and notification have separate results.
The notifier reads source evidence through GitHub's API and verifies npm;
it never executes the released package or checks out release-controlled code.
npm can serve a fresh version's metadata minutes after its tarball, so the
notifier retries a missing version, HTTP 404/429/5xx or a network failure for
about 10 minutes before failing, waiting at least as long as an npm
`Retry-After` asks. Other errors and the identity and provenance checks fail
at once.

Configure `INFRA_ONE_RELEASE_WEBHOOK_URL` (variable) and
`INFRA_ONE_RELEASE_WEBHOOK_SECRET` (secret) in the `release-announcements`
GitHub environment, restricted to `main`. The endpoint belongs to the
production **RCL release summaries** automation. Keep its configured agent
and Slack channel enabled. No Slack or model-provider credential goes in CI.

For a failed notification, rerun **Announce release** or dispatch it on `main`
with the successful **Release** run's numeric ID. The repository/version key
is stable across retries, so an accepted release cannot be posted twice.
Acceptance means the production worker has queued the summary; inspect its
Automation delivery/run for final success. If a run has `failed_after_claim`,
inspect Slack before reconciling it; never bypass idempotency to force a resend.
Disable this notification workflow or its production automation to stop new
announcements without affecting npm publishing. `NOTIFICATION_DRY_RUN=1`
validates release evidence locally without requiring or calling the webhook.

## Architecture Overview

_Add a brief overview of your project architecture_

## Conventions & Patterns

_Add your project-specific conventions here_

<!-- BEGIN BEADS INTEGRATION v:1 profile:minimal hash:970c3bf2 -->
## Beads Issue Tracker

This project uses **bd (beads)** for issue tracking. Run `bd prime` to see full workflow context and commands.

### Quick Reference

```bash
bd ready              # Find available work
bd show <id>          # View issue details
bd update <id> --claim  # Claim work
bd close <id>         # Complete work
```

### Rules

- Use `bd` for ALL task tracking — do NOT use TodoWrite, TaskCreate, or markdown TODO lists
- Run `bd prime` for detailed command reference and session close protocol
- Use `bd remember` for persistent knowledge — do NOT use MEMORY.md files

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/SYNC_CONCEPTS.md for details and anti-patterns.

## Agent Context Profiles

The managed Beads block is task-tracking guidance, not permission to override repository, user, or orchestrator instructions.

- **Conservative (default)**: Use `bd` for task tracking. Do not run git commits, git pushes, or Dolt remote sync unless explicitly asked. At handoff, report changed files, validation, and suggested next commands.
- **Minimal**: Keep tool instruction files as pointers to `bd prime`; use the same conservative git policy unless active instructions say otherwise.
- **Team-maintainer**: Only when the repository explicitly opts in, agents may close beads, run quality gates, commit, and push as part of session close. A current "do not commit" or "do not push" instruction still wins.

## Session Completion

This protocol applies when ending a Beads implementation workflow. It is subordinate to explicit user, repository, and orchestrator instructions.

1. **File issues for remaining work** - Create beads for anything that needs follow-up
2. **Run quality gates** (if code changed) - Tests, linters, builds
3. **Update issue status** - Close finished work, update in-progress items
4. **Handle git/sync by active profile**:
   ```bash
   # Conservative/minimal/default: report status and proposed commands; wait for approval.
   git status

   # Team-maintainer opt-in only, unless current instructions forbid it:
   git pull --rebase
   bd dolt push
   git push
   git status
   ```
5. **Hand off** - Summarize changes, validation, issue status, and any blocked sync/commit/push step

**Critical rules:**
- Explicit user or orchestrator instructions override this Beads block.
- Do not commit or push without clear authority from the active profile or the current user request.
- If a required sync or push is blocked, stop and report the exact command and error.
<!-- END BEADS INTEGRATION -->

<!-- BEGIN BEADS CODEX SETUP: generated by bd setup codex -->
## Beads Issue Tracker

Use Beads (`bd`) for durable task tracking in repositories that include it. Use the `beads` skill at `.agents/skills/beads/SKILL.md` (project install) or `~/.agents/skills/beads/SKILL.md` (global install) for Beads workflow guidance, then use the `bd` CLI for issue operations.

### Quick Reference

```bash
bd ready                # Find available work
bd show <id>            # View issue details
bd update <id> --claim  # Claim work
bd close <id>           # Complete work
bd prime                # Refresh Beads context
```

### Rules

- Use `bd` for all task tracking; do not create markdown TODO lists.
- Run `bd prime` when Beads context is missing or stale. Codex 0.129.0+ can load Beads context automatically through native hooks; use `/hooks` to inspect or toggle them.
- Keep persistent project memory in Beads via `bd remember`; do not create ad hoc memory files.

**Architecture in one line:** issues live in a local Dolt DB; sync uses `refs/dolt/data` on your git remote; `.beads/issues.jsonl` is a passive export. See https://github.com/gastownhall/beads/blob/main/docs/SYNC_CONCEPTS.md for details and anti-patterns.
<!-- END BEADS CODEX SETUP -->

## Skill definitions are generated

The six `SKILL.md` files under `.claude/`, `.agents/`, and `.codex/` are
generated from `skills/src/*.md` — do not edit them directly. Edit the source
and run `npm run build:skills`; `npm test` fails if they drift.

They are not symlinks because the variants differ on purpose: Claude Code uses
`/rcl` and `run_in_background`, while Codex uses `$rcl` and nohup/PID polling.
The template expresses that with `{{PREFIX}}`, `{{DIR}}`, and
`{{#claude}}` / `{{#codex}}` blocks.
