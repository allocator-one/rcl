# Changelog

## Unreleased

- Review a PR that changes binary files instead of failing with "A complete PR
  patch contains binary changes". The council reviews the text changes; each
  binary file stays bound in `diff_sha256` by its blob id, and
  `run.target.binary_files` lists the count and up to 100 paths with their blob
  ids. The complete-patch reader decides what is binary from the content alone,
  so a `.gitattributes` `binary` or `-diff` rule cannot take a text change out
  of the patch it reads, and it refuses a "binary" file whose content is valid
  UTF-8 text, such as a source file with a NUL byte, or whose name is a known
  source language or whose mode is executable. GitHub's own binary verdict no
  longer lets a file skip review: a PR with a binary change is always read from
  git, and a fetch that exceeds its bound names the bound and the PR's binary
  size (RCL-243).
- Refuse a binary that a PR only renames to a source name or only marks
  executable, as rcl already did for a binary whose content changes. A text
  file renamed or marked executable, and a binary renamed to another generic
  name, are reviewed as before (RCL-260).
- Refuse a renamed or newly executable file that Git gives no text-or-binary
  answer for, instead of letting it through unclassified (CLI-205).
- Stop the **Sync skills** workflow from opening pull requests in the five Infra
  One repositories that now vendor their `/rcl` skills from the infraone fork:
  `skills/consumers.json` is empty, the workflow reads it, says "No consumers
  configured" and succeeds without minting a token, and the app token's
  `repositories` come from that file instead of a second hard-coded list
  (RCL-257).

## 4.5.47 - 2026-11-19

- Make `google/gemini-4-hydrogen` the default secondary specialist reviewer,
  replacing `google/gemini-3.8-flash`. In a 16-round replay it caught 14 of 26
  confirmed findings against 7, with no timeouts and a p90 of 104 s against
  540 s (RCL-246).

## 4.5.46 - 2026-11-11

- Refuse the `cross-context-coupling` lens when it is requested by name without
  a `couplingLens` section, instead of warning and running a seat with no
  contexts that could only say nothing (RCL-242).
- Cap the scan candidates the lens lists per chunk at 40 with a count of the
  rest, so the untrusted notes, which sit outside the secured-diff byte budget,
  stay bounded (RCL-242).

## 4.5.45 - 2026-11-10

- Add the opt-in `cross-context-coupling` lens (RCL-49). With a `couplingLens`
  section declaring a repository's bounded contexts, a deterministic scan finds
  added lines in one context that reference another context's modules and hands
  only those candidates to an advisory reviewer, which asks whether the shared
  part should move to a neutral context before the new consumer lands. Neutral
  contexts and intended references are configurable, the reviewer is instructed
  to report at `minor` by default (a request, not a cap, so findings at that
  severity never gate), the scan's candidates reach the reviewer as untrusted
  user-prompt data rather than system-prompt text, and the role does not run
  without the section. It catches code coupling in a diff only, not drift in tickets or
  docs or across PRs that share no line.

## 4.5.44 - 2026-11-10

- Admit explicitly bounded full-patch reviews above the ordinary 32-chunk limit
  while preserving the default limits, exact input retention, guarded review
  accounting, and complete-seat checks. For large pull requests, verify the
  repository and exact commits and read the full pinned Git diff before any
  paid dispatch; incomplete GitHub file patches fail closed. The hosted gate
  accepts a capacity grant of three labels, `rcl-cap/<head-sha>`,
  `rcl-cap-chunks/<n>` and `rcl-cap-calls/<n>`, each last applied by a
  repository writer, without changing the default workflow (RCL-162). The limits
  are the label names, never a description, which anyone with label-edit rights
  could change after the approval; the issue timeline records who applied each
  limit. A patch filename that validly contains U+FFFD, written by Git as octal
  UTF-8 bytes, is accepted; only a raw replacement character is refused. The pinned diff also ignores a
  repository-local `diff.ignoreSubmodules`, so submodule changes stay in the patch.
  A local Git timeout or output-limit failure while reading the origin or checking
  ancestry keeps its own refusal instead of selecting hosted acquisition. A patchless binary, mode-only or
  pure-rename change is certified under either Git path quoting, and an attested PR
  review refuses `--max-review-chunks` and `--max-blocking-calls` unless the
  exact-head label grant supplies the same values.
  A non-ASCII path that also needs C-quoting is matched in the form Git prints under
  `core.quotepath=false`.
  The pinned diff is read with Git's default path quoting, so a filename that really
  contains U+FFFD is told apart from a replacement left by lossy decoding.
  A pinned patch whose bytes are not valid UTF-8 is refused instead of having those
  bytes replaced, locally and from hosted acquisition.
  A `git diff --no-index` patch whose two verified marker paths differ is still
  accepted, as it was before path verification.

## 4.5.43 - 2026-11-10

- Accept `comprehensive` for `rcl review-plan --focus` (RCL-55). `--help` named it
  as the default, but the validator rejected it. It now runs the same unfocused
  prompts as omitting the flag, and the error lists it with the other modes.

## 4.5.42 - 2026-11-10

- Review direct OpenAI models at `high` reasoning effort (RCL-240). rcl sent no
  `reasoning_effort` on OpenAI review calls, so Sol reviewed at its provider
  default. A replay of 20 recent rounds found that high caught 14 of 16
  verifier-confirmed findings against 11 at the default. Its p50 was 32 s and
  its p90 60 s, inside Opus's own window, so rounds do not get longer. The
  new `openaiReasoningEffort` setting (`low`, `medium` or `high`) overrides
  it. The OpenAI seat stays `openai/gpt-6-sol`: in the same replay
  gpt-6.1-sol raised fewer findings at every effort, and at high it was
  4.6× slower.

## 4.5.41 - 2026-11-10

- Keep provider calls on HTTP/1.1 under Node's environment proxy (RCL-233). With
  `NODE_USE_ENV_PROXY=1` (or `--use-env-proxy`) and a proxy variable set, Node
  installs its own `EnvHttpProxyAgent` before user code runs; the HTTP/1.1
  transport from RCL-213 took it for a customised dispatcher and left it alone,
  so proxy users on Node 26 could keep HTTP/2 through the tunnel. The transport
  now replaces an option-less `EnvHttpProxyAgent` with one that has
  `allowH2: false`; a dispatcher a `--import` preload customised still survives,
  including one with its own `httpProxy` or `httpsProxy` (an explicit `noProxy`
  stays private inside undici's agent and is not detected).

- Publish `@allocator-one/rcl` with an `npm-shrinkwrap.json` (RCL-208). The
  tarball declared its ten runtime dependencies with caret ranges and no
  lockfile, so each install resolved whatever was newest within them. `npm
  pack` now generates a production-only shrinkwrap from `package-lock.json`
  (`prepack`, removed again by `postpack`) and the release job refuses a
  tarball without it. npm applies it to registry installs; a local tarball
  install ignores it, see AGENTS.md.

## 4.5.40 - 2026-11-10

- Name the problem when `rcl evidence retriage-finding --reason-file` points at a
  directory (RCL-217). An empty path, which is what an unset variable becomes in
  a launcher run under `env -i`, resolves to the working directory, and a
  directory stdin behind `/dev/stdin` is one too; both surfaced as a bare
  `EISDIR: illegal operation on a directory, read`. The refusal now says the
  path must be a regular file and that rcl reads no stdin. `--submit` never
  read stdin.

## 4.5.39 - 2026-11-10

- Accept a group-writable recovery-lock ancestor when its group is the owner's
  own user-private group (RCL-204). Ubuntu's umask 002 leaves the home
  directory, checkout and `.git` at 775, and `rcl converge-stale --apply` refused
  them with `unsafe_recovery_lock_ancestor`. The claim is deliberately narrow:
  local files, the listed userdb locations and no ACL. The group counts as
  private only when it is the owner's primary group, `/etc/group` lists no other
  member, no other user has it as primary group, and `/etc/passwd` repeats
  neither a username nor the owner's uid. Ids compare as numbers (`01000` is
  `1000`), and a row with an id that is not plain decimal is refused.
  A password hash in `/etc/group` refuses the exemption; a password kept in
  `/etc/gshadow` cannot be read without root and is outside the claim.
  `/etc/nsswitch.conf` must list `files`
  for `passwd` and `group` and name no other source than `files` or `systemd`
  for `passwd`, `group` and `initgroups`. `systemd` counts as local only while
  none of `/etc/userdb`, `/run/userdb`, `/run/host/userdb`, `/usr/lib/userdb`
  and `/usr/local/lib/userdb` holds a record and no systemd-homed socket exists
  under `/run/systemd/userdb`. A userdb service registered elsewhere, or one
  started after the check, is outside the claim. A `passwd`, `group` or
  `initgroups` line that is repeated or spelled with a space before the colon
  fails closed. The directory must also have
  no POSIX ACL. An unreadable account database, a shared group, an LDAP, SSSD
  or NIS source, an ACL, world-write, a root-owned group-writable directory
  (also for a root caller) and the 0700 lock root are refused as before. The
  error now names the offending path, its owner and mode, and the fix.

## 4.5.38 - 2026-11-10

- Let a council launch from an agent session without the `harness keys exec`
  wrapper (RCL-203). Claude Code's auto-mode permission classifier refuses
  `harness keys exec … --override -- <child>` as credential exploration, so
  every round had to be started by hand by the owner. `rcl review
  --harness-keys-first` now takes the provider keys from the Harness login
  itself, ahead of the environment: ambient provider keys (including
  `GOOGLE_API_KEY`) are dropped and the keys Harness serves are injected for the
  run only, so a provider Harness does not hold reads as missing instead of
  silently reusing an ambient key. It works in any repository and fails closed:
  not logged in, `RCL_NO_HARNESS_KEYS` set or an unreachable backend refuse the
  launch (`harness_keys_unavailable`, no attempt claimed) and never fall back
  to the environment. A backend that serves no provider keys refuses the same
  way; one that serves only some names the providers it left out when a launch
  then refuses for lack of them, and the default roster is no longer trimmed
  quietly for a missing OpenRouter key. Without the flag, the environment still wins.

## 4.5.37 - 2026-11-10

- Report `launching` while an accepted convergence review prepares credentials,
  configuration and its diff, before the round registers (RCL-236). Native
  target ownership now covers that startup window, and `converge-status --wait`
  waits through it. A PR-bound patch with a convergence target uses guarded
  launch when no attempt was explicitly preclaimed, so its pending and completed
  `lastLaunch` records remain visible outside review cycles too.

## 4.5.36 - 2026-11-10

- Resolve the temporary directories in `test/converge/fresh-review-close.test.ts`
  to their real paths (RCL-237). On macOS `os.tmpdir()` is a symlink
  (`/var/folders/…` to `/private/var/…`), so the fixtures tripped the review
  cycle directory check, which correctly refuses a path that is not its own
  real path. Three tests failed on a clean checkout there; the check is
  unchanged.

## 4.5.35 - 2026-11-10

- Make `rcl converge-status` resolve a pull request by every form it accepts
  (RCL-235). `--target owner/repo#N` or a pull request URL reported
  `not_launched` for a round that was recorded under the `<repo>-<N>` slug, so
  a lane using that form would relaunch a live round or wait on a dead one. A
  pull request reference now also reads the slug and `owner/repo#N` keys and
  answers from the one with the latest launch; a slug reads only its own key,
  so query the key the round launched under. `--json` adds `requestedTarget`
  when the answer came from another key than the one passed. A reference that
  names no key (`#N`, a bare number, an issue URL) is refused with
  `converge_target_form_unsupported` instead of reading as not launched.

## 4.5.34 - 2026-11-10

- Leave generated paths out of the reviewed patch of a PR (RCL-209). A release
  that refreshes a bundled, served artifact (harness-cli#93 changed a 4.2 MB
  OpenAPI spec and its generated help) could not be reviewed: the patch was
  over the 64,000-line cap, so nothing could converge or pass the enforced
  gate. For a PR whose full patch is over that cap, paths the base commit's
  root `.gitattributes` marks `linguist-generated` now keep their file entry
  (name, status, line counts and blob id, so `diff_sha256` still binds the full
  head) but contribute no patch lines; a PR that fits is reviewed whole. The
  base is the authority, never the head, so a PR cannot exempt its own files.
  `run.target.left_out` records the reason, the commit, the count and up to 100
  paths. Only a modified or deleted file is left out (an added or renamed one
  stays reviewed), and so is any file below a directory with its own
  `.gitattributes` (found in one recursive tree read; a truncated tree fails
  the review) or under a rule the reader does not understand. A
  `.gitattributes` the API cannot read fails the review instead of silently
  reviewing a different patch.

## 4.5.33 - 2026-11-10

- Show which credential `rcl telemetry status` resolved (RCL-234). It now
  prints the credential file path, the host and why that file won: an
  org-scoped login for the repository's org, or the legacy `credentials.json`
  and why no org-scoped login applied (no org in the repo config, no login on a
  known host, or an org file naming a different host). `--json` adds
  `credential.file` and `credential.reason`. The token is never printed, and
  the reason names only the host, never user-info or a query from a stored URL.

## 4.5.32 - 2026-11-09

- Resume a checkpointed pending retry after its host dies even when the attempt
  cap is exhausted (RCL-214). `--resume-pending --preview-pending` authenticates
  the existing successor and its original package instead of requiring another
  attempt. Recovery retains the run, round, spent claims, deadline and call
  limits; a missing journal refuses before state changes. If the terminal report
  was already retained, replay its exact bytes and reviewer artifact without
  rerunning reviewers or verification.

## 4.5.31 - 2026-11-09

- Read the org-scoped login harness-cli writes, so evidence delivery and model
  key fetches stop using a stale legacy token (RCL-211, RCL-212). harness-cli
  1.16+ stores `harness login` in `credentials-org-<hash>.json` next to
  `credentials.json` and leaves the legacy file as it was; once that token
  expired, every evidence upload and `rcl evidence status` failed with HTTP 401
  although `harness whoami` passed and logging in again changed nothing. In a
  repository whose `.harness-cli/config.json` names an `org`, rcl now reads that
  org's login first, as harness-cli does: under the default host, then the host
  of the legacy login, then the hosts `harness login` approved in
  `trusted-hosts.json`, and falls back to `credentials.json` as before. The
  repository's own `url` is never used to choose a host.

## 4.5.30 - 2026-11-09

- Pin that `rcl` starts without `HOME` (RCL-207). A launch with `HOME`
  stripped reads the stored Harness login from `XDG_CONFIG_HOME` and keeps
  its outbox under `RCL_DATA_DIR`, falling back to the account's home from the
  password database. The `$HOME is not defined` failure seen in such launches
  came from the asdf shim in front of `rcl`, not from `rcl`; the `rcl` skill
  now says why its launch allowlist keeps `HOME`.

## 4.5.29 - 2026-11-09

- Continue a guarded review on a changed head without `--retry-reason` when
  the previous round reached its blocking quorum and was admitted, even though
  one seat errored or returned `parse_failed` (RCL-205). Such a launch records
  `hardFailure`, and the guard refused the next head with
  `infrastructure_failure` although the quorum had already absorbed the
  failed seat. Inconclusive or unadmitted launches still need the bounded
  retry reason or their existing admission and stale paths, and admitted
  inputs still refuse re-review.

## 4.5.28 - 2026-11-09

- Name the supported retry when `--retry-report` is given an inconclusive
  launch that recorded its own blocking health (RCL-202). Since 4.2.0 a
  completed launch stores its blocking seats natively, so the bounded retry
  needs only `--retry-reason`; `--retry-report` proves health only for
  4.1.10–4.1.12 aggregate-only launches. Such a launch was refused with the
  generic `retry_report_invalid`, which read as a broken report. It now
  refuses with `retry_report_current_health`, naming the recorded seats and
  the `--retry-reason` path, before any claim. Other `retry_report_invalid`
  refusals name the failed invariant, such as
  `retry_report_binding_mismatch`. The legacy proof itself is unchanged.

## 4.5.27 - 2026-11-09

- Pin provider calls to HTTP/1.1 so concurrent reviewer calls stop failing under
  Node 26 (RCL-213). Node 26's built-in `fetch` negotiates HTTP/2 and sends every
  parallel call to a provider over one connection; when that connection reset,
  the whole batch failed together (`Connection error.`, `terminated`,
  `BAD_RECORD_MAC`) and multi-reviewer rounds ended inconclusive. `rcl` now
  installs an `undici` dispatcher with HTTP/2 off at startup, so each call has
  its own socket, as it did under Node 24. Lowering `concurrency` or running
  Node 24 is no longer needed. With Node's environment proxy enabled (`NODE_USE_ENV_PROXY=1` or `--use-env-proxy`) the dispatcher keeps
  honouring `HTTPS_PROXY`/`NO_PROXY`. A global dispatcher already set by a `--import`
  preload (for example one that raises undici's headers timeout) is left in place.
  Adds `undici` as a dependency.
- Report a converge round that stopped without a report instead of leaving
  callers to wait on it. A forked converge worker that returned while its
  council ran in the background took the council with it, and two lanes then
  waited about an hour on a round nothing would finish. New
  `rcl converge-status --target <t> [--head <sha>]` reads native state
  without changing it and reports `running` (a review process holds the
  target), `dead` (the pending launch's process is gone), `not_launched`,
  `completed` or `failed`, exiting 6 when the round is abandoned; `--wait`
  polls until the round finishes or dies. The converge skill now tells a
  worker never to return while its council runs and to check this command
  whenever a round's progress is in doubt (RCL-232).

## 4.5.26 - 2026-11-09

- Re-dispatch a timed-out blocking call once inside a guarded council. A
  four-seat review of a large pull request finished 11 of 12 calls twice, each
  time losing the same kind of call to a provider stall at the 15 and 20 minute
  limits; the round was inconclusive and the only supported way on was a new
  attempt that paid all 12 calls again. When the other calls are done and the
  blocking quorum is unmet, the council now runs each timed-out call one more
  time under its journal, keeping every seat, chunk and the quorum, and a call
  that stalls twice stays a timeout. Rounds already at quorum and calls that
  failed with an error are unchanged (RCL-231).

## 4.5.25 - 2026-11-07

- Let `rcl converge-rejected` recover any report rcl refused locally, so a
  refusal no longer strands the converge target until someone passes
  `--start-over`. Until now only four named refusals (a missing gating label, a
  blank finding file or title, a valid strict fallback below telemetry level
  `full`, the 4.5.23 verdict refusal) were disposable; any other answered
  `terminal_rejection_unsupported_local_rejection`. A refusal is now disposable
  when the stored envelope projects from the report, no diagnostic is a
  delivery one, and this release refuses the report with the same diagnostics
  or an older release recorded the refusal and this one accepts the report. The
  original report and quarantine stay retained, spent attempts stay spent, and
  the next launch still needs a retry reason. An applied recovery is no longer
  re-judged by later releases, only its retained bytes are checked (RCL-230).

## 4.5.24 - 2026-11-06

- Accept a critical or consensus finding whose verification is `confirmed`,
  `insufficient_evidence` or `unavailable`. Since RCL-198 only a refutation
  removes the tier such a finding earned, but the local report validator still
  demanded no verification on it and refused a conclusive council's own report
  (exit 4, then `terminal_rejection_proof_required`). `rcl converge-rejected`
  also accepts a quarantined 4.5.23 report refused for that mismatch, once the
  current validator accepts it, so a pull request stuck on one can launch its
  bounded retry (RCL-228).

## 4.5.23 - 2026-11-06

- Stop a converged round from pushing the pull request into another one. A fix
  to a non-gating finding no longer resolves a round as
  `fixes-pending-fresh-round`; the resolution reports `gatingFixedThisRound`
  next to `fixedThisRound`, and `converge-verdict` tells the agent to leave a
  non-gating fix out of the PR. The `rcl-converge` skill now ends the loop at
  a converged round with the head unchanged: no push for a non-gating fix, a
  rebase or a merge of the base branch unless it conflicts, a branch rule
  requires it, or the user asks (RCL-218).

- Refuse a dismissal of a gating finding that does not quote the code it
  relies on. `converge-verdict --dismissed` and `rcl evidence
  retriage-finding` require at least one `path:line` or `path:start-end`
  citation followed by the quoted code in backticks, and check each quote
  against the cited lines of the reviewed commit. Nothing is recorded when a
  quote is missing or does not match. Non-gating dismissals are unchanged
  (RCL-201).

- Verify critical and consensus findings before they gate, with the task
  context (the `--spec` text and the pull request's title and description).
  A refuted one no longer gates; any other verdict, including an unavailable
  verifier, keeps its tier. Verifier contract version 3; version 1 and 2
  captures replay unchanged (RCL-198).
- Converge a round whose every new gating finding repeats a standing
  dismissal: same file, category and lines within the dedupe window, with
  both title and description overlap at the dedupe threshold. Those findings are classified
  `suppressed` with the dismissed identity in their reason, and the ledger
  entry records it as `repeatOf`. One genuinely new gating finding keeps the
  round actionable, and escalation to critical still re-gates. A later
  sighting of a suppressed repeat stays suppressed only while it still repeats
  the dismissed lines; drift or escalation to critical re-gates it. New ledger
  entries keep hashed description tokens for this match, never claim text
  (RCL-199).

## 4.5.22 - 2026-10-30

- Let a review cycle run without GitHub credentials in the reviewer process.
  `rcl pr-snapshot <owner/repo#N> --out <file>` captures the pull request's
  head, base and open/merged state in a parent that holds the credential, and
  `rcl review --pr-snapshot <file>` confirms the reviewed head from it instead
  of calling GitHub, for `--start-over` and every round within a cycle. The
  file is refused when another user could write it, when it names another pull
  request, or when it is more than 15 minutes old (RCL-216).
- Add `rcl converge-close-fresh --preview|--apply`, an audited close of a
  fresh-review operation whose launch died before the council wrote anything.
  It proves from native state that the launching process is dead, its council
  journal holds no reviewer result and the cycle admitted no round, retains
  the exact operation, run and attempt bytes it rested on, and marks the
  operation terminal with a reference to the audit. It creates or releases no
  round, finding, verdict or attempt (RCL-216).

## 4.5.21 - 2026-10-30

- Let an explicitly authorized bounded successor follow an authenticated
  finalize-only cycle recovery. The recovery receipt is now verified against
  the round cap it was issued on before a requested `--max-rounds` applies, and
  a recovered unknown dispatch no longer refuses a fresh attempt at unchanged
  exact inputs when a bounded retry reason is supplied. Attempts, caps and the
  unknown provenance of the recovered dispatch stay cumulative, and the
  successor starts a new journal instead of reusing the rejected attempt's.

## 4.5.20 - 2026-10-26

- Bind PR reviews to the comparison merge base instead of the moving base
  tip, and refuse a locally checkable PR patch whose declared base is not
  its common ancestor with the head. Include every resolved base in new
  guarded input digests, so a base-only correction can use audited stale
  recovery without changing the head, patch or spec. Historical pending
  export and finalize-only retain their original input format and separate
  base-receipt checks. Already-claimed legacy recovery successors remain
  replayable only with the exact captured inputs and plan.
  Clarify the capture steps in the generated converge skills (RCL-210).

## 4.5.19 - 2026-10-21

- Verify large reviews instead of falling back at a fixed deadline. The whole
  verification pass's deadline now covers two waves of concurrent verifier
  batches at the configured bound, then grows in proportion to the waves, up
  to four times that bound. A review with 116 single-model candidates
  (fifteen batches) gets 1,500 s instead of 600 s. The bound is derived from
  the planned batches alone. The report records it as
  `run.gating.verification_pass_effective_timeout_ms` when it exceeds the
  configured `verification_pass_timeout_ms`. A pass that still overruns falls
  back to the strict fallback as before. A per-call bound left at its default
  follows the scaled pass, so one slow batch still ends at the pass deadline.
  An attested review renews its run credential again just before delivery,
  since a longer pass can outlast the one it renewed before verification.
  Retained checkpoint plans keep their recorded bound (RCL-206).

## 4.5.18 - 2026-10-21

- Declare the strict fallback instead of leaving findings unlabelled when a
  verified-consensus run's whole verification pass fails. Such a report was
  refused before delivery, since an unlabelled finding reads as `none`.
  Assembly now labels every kept critical or important finding
  `strict_fallback` with verification `unavailable` and every other finding
  `none`, and records `run.gating.strict_fallback` as `{version: 1, cause:
  verification_pass_timeout | verification_pass_failed}`: the form Harness
  accepts (IO-14611). The CI verdict stays the conservative severity gate.
  Delivery checks that form exactly and still refuses unlabelled
  verified-consensus findings and a `strict_fallback` label without the
  marker. It refuses such a run at a telemetry level that never sends its
  report, and does not report it complete when the organization takes no
  `report_json`, which Harness needs before it counts the run. `rcl telemetry
  flush` likewise fails a queued fallback whose report_json the outbox
  dropped, never held, or the organization refuses, instead of reporting it
  delivered. `rcl evidence recover-run` accepts a declared fallback and checks
  it exactly. `rcl converge-rejected` can dispose of a fallback refused only
  for its telemetry level. Claim recovery counts a `strict_fallback` blocker
  as a gated sighting. Reports refused before this release stay refused
  (RCL-160, RCL-167).

## 4.5.17 - 2026-10-12

- Recover an interrupted ordinary launch whose council had no async
  reviewers. `--export-pending-package`, its preview, `--finalize-pending-only`
  and `--resume-pending` now accept an ordinary package that retains no async
  results, bound with `--resume-async-sha256 none`, when the original guarded
  input declared no async roles or async roster seats. A launch whose council
  had async seats but retained no results is still refused. Export of such a
  zero-async ordinary launch no longer needs an async store the checkout never
  created; every other export still requires it. Combined `--resume-pending`
  now refuses any package for a cycle-backed launch, so a version-2 package
  stripped of its cycle binding can no longer bypass cycle recovery (RCL-195).

## 4.5.16 - 2026-10-12

- Share bounded task context with every reviewer. The `--spec` text (up to
  16 KiB) and, for a pull request target, its title (300 characters) and
  description (4 KiB) now reach every role and chunk, including async
  reviewers, as untrusted reference data in their own neutralized block;
  `spec-compliance` still receives the full spec. Truncation is marked. A
  review without a spec or PR text builds byte-identical prompts; one with
  them sees its effective inputs change once across this upgrade, while
  `--export-pending-package` still authenticates a pending launch recorded
  with the earlier prompts (RCL-191).

## 4.5.15 - 2026-10-11

- Document the files-only `--context` contract. The `review` and
  `review-plan` help and the README no longer promise directories: an
  ordinary review warns and skips a directory, and a guarded review refuses to
  launch. Context collection is unchanged (RCL-190).
- End a fresh-review operation that Harness refused for good. A 4xx refusal or a
  disabled organization, confirmed against the active cycle, now restores the
  target and finishes the operation, so the next `--start-over` requests a new
  cycle instead of reusing the refused one. Every refusal names the server's
  HTTP status and reason (RCL-193).

## 4.5.14 - 2026-10-11

- Journal every guarded council's reviewer calls and resume an interrupted
  council under its existing attempt and round. Rerunning the same command
  after a kill, host timeout or the new `--max-slice-minutes` budget (no new
  call after N minutes, running calls finish, exit 5) reuses every journaled
  result and runs only the calls that never finished; a call in flight when a
  process ended is dispatched at most once more.
  Scheduling, provider caps, reviewers and quorum are unchanged, and a launch
  without a matching journal keeps the unknown-dispatch refusal (RCL-80).
- Document recovery for a round admitted against the wrong patch: leave it
  and its findings untriaged, report the mismatch, and only when the user asks
  start a fresh review with `--start-over` on a patch captured from the merge
  base. Harness then counts only the new cycle's evidence, so the wrong-patch
  round never approves a merge (RCL-129).

## 4.5.13 - 2026-10-11

- Drop a reviewer finding whose file or title is blank or contains NUL, as
  a blank line number already is. The evidence protocol refuses such a
  finding, and one refused finding left its whole converge target
  unrecoverable. `rcl converge-rejected` now also disposes of a run refused
  locally only because a finding's file or title was blank: it reads the
  retained report through a proof-only schema and checks every recorded
  diagnostic against the projected envelope row (RCL-189).
- Wait up to 12 s for the Harness model-key fetch and retry it once after a
  timeout, network error, 429 or 5xx. When it still fails, the note and a
  `missing_provider_credentials` launch refusal name why, instead of listing
  only the missing providers (RCL-188).

## 4.5.12 - 2026-10-07

- Preserve and authenticate retained ordinary input packets when recovering a
  cycle-free legacy launch with an omitted exit code. Verify the exact packet
  digest, guarded input hash, target, original report and launch bindings;
  refuse missing, changed or inconsistent packets without altering history.
  This covers the original RCL-187 record, including its retained base binding.
  The 4.5.11 release was cancelled during validation before npm publication.

## 4.5.11 - 2026-10-07

- Recover delivery bookkeeping for a completed, cycle-free legacy hard-failure
  launch whose terminal exit code was never recorded. Validate the original
  attempt claim, authenticated stored report and blocking reviewer health
  before binding a strong delivery receipt. Preserve the absent exit code,
  original evidence and accounting; stale disposition and fresh exact-head
  review remain required before a successor can approve a merge (RCL-187).

## 4.5.10 - 2026-10-05

- Verify the current unmerged GitHub pull request head during guarded review
  cycle continuation. A stale Harness status projection no longer blocks a
  review of the exact live head; a changed or merged pull request and an
  unavailable authoritative read still fail closed. Preserve the original
  cycle receipt and cumulative review accounting (RCL-185).

## 4.5.9 - 2026-10-05

- Activate an exact retained private reviewer outbox through the explicit
  terminal reviewer preview/apply/resume operation when its server run is
  absent. Pin the exact Harness principal, full envelope, JSON and Markdown,
  private artifact and terminal lineage; journal an immutable pre-POST intent,
  permit at most one activation POST, and require exact server readback plus a
  separate recovery acknowledgement. Recovery transmits the retained envelope
  and reports byte for byte, including optional Markdown, then clears only the
  matching native delivery-pending marker without changing attempts or admitted
  rounds. Reviewer calls stay unchanged, and generic telemetry flush and retry
  cannot bypass an armed activation. Preserve
  4.5.8's mode-less target/run delivery and JSON/exit contract when no private
  outbox exists; retained outboxes require the explicit safe operation (RCL-183).
- Add preview/apply/resume claim recovery on the existing native target, with
  explicit adoption of interrupted operations and read-only refresh of claim
  history. Preserve original evidence, attribution, unresolved findings and
  review accounting while requiring compatible backend support (RCL-76,
  RCL-123).
- Bind recovered review production and admission to the retained predecessor,
  exact standalone attempt claim and existing review cycle. Preserve ordinary
  continuation and require independent native, enforced and CI gates after
  recovery (RCL-123).

## 4.5.8 - 2026-10-04

- Retain guarded review inputs with a canonical string table so large patches
  repeated across reviewer prompts no longer exceed the preclaim recovery
  packet limit. Recovery still authenticates the exact expanded input, accepts
  existing raw captures and rejects oversized unique work before spending an
  attempt. New exports identify the compact guarded input with
  `guardedInputRepresentation`; unmarked raw ordinary and cycle packages remain
  readable (RCL-180).

## 4.5.7 - 2026-10-04

- Retry Anthropic streams when the SDK wraps a terminated stream around a
  bounded transient transport cause. Permanent TLS failures, unclassified
  terminated errors and user aborts remain terminal (RCL-161).

## 4.5.6 - 2026-10-04

- Separate the historical launch head from the current live pull-request head
  when finalizing a cycle-backed pending launch. `--head-sha` continues to
  authenticate the captured launch and package, while
  `--expect-pr-head-sha` fails closed unless the open PR remains at the exact
  current head, and apply requires the exact two-head binding returned by
  preview. This permits safe recovery after the PR advances without
  weakening cycle membership, state, accounting or retained-artifact checks
  (RCL-181).

## 4.5.5 - 2026-10-04

- Recover a dead launcher inside an active review cycle by authenticating its
  exact input, cycle, attempt, round, caps and retained async history. The
  finalize-only transition archives unattributed async bytes, records the
  blocking outcome as unknown and preserves findings and accounting. A later
  attempt is allowed only after its terminal receipt verifies and the exact
  review inputs materially change; identical head and input remain refused.
  New cycle launches retain their guarded input before spending the claim. Cycle
  history is occurrence-bound, including duplicate-byte results and cycles
  with no completed async artifacts (RCL-146).

## 4.5.4 - 2026-10-04

- Add preview/apply historical delivered-review reconciliation for a named
  retained predecessor after `lastLaunch` advances. The immutable native
  state, attempt ledger, retained report, stale-receipt chain and authenticated
  server projection are bound while preserving the successor launch and all
  review accounting (RCL-178).

## 4.5.3 - 2026-10-04

- Strengthen delivered hard-failure reconciliation with a versioned marker
  bound to the exact input digest, claim PID, review cycle and reconciliation
  time. Every hard-failure marker now requires live server provenance and exact
  server/native cycle, repository and pull-request authority. Existing 4.5.2
  markers and stale audit receipts remain readable and can be authenticated
  forward without changing attempts, rounds, findings or provider calls
  (RCL-177).

## 4.5.2 - 2026-10-03

- Continue a guarded review when an old-head report retained `hardFailure`
  after its exact evidence delivery was reconciled and its blocking reviewer
  health was conclusive. Authenticated delivery reconciliation records an exact
  durable marker, including a guarded backfill for 4.5.1 delivery failures.
  The audited `converge-stale` variant preserves the original report and
  accounting, binds the replacement inputs and explicit retry reason, and
  claims only the next attempt and native round. Pending,
  local-invalid, unhealthy, same-input, mismatched and exhausted work remains
  fail closed (RCL-177).

## 4.5.1 - 2026-10-03

- Stop publishing `review-council`. Every consumer installs
  `@allocator-one/rcl`, and the former name is deprecated on npm with a pointer
  to it; installers still remove an existing `review-council` first (RCL-175).

## 4.5.0 - 2026-10-03

- Publish as `@allocator-one/rcl`. The package keeps the `rcl` executable and
  the `.review-council.{yml,yaml,json}` configuration files. Every release also
  publishes the same files as `review-council` until consumers have moved;
  remove `review-council` before installing (`npm uninstall -g review-council`),
  because both packages own the `rcl` executable. The verified installer and
  the `/rcl` skill install the new package and remove the old one first. The
  release announcement now validates provenance for the scoped package, and
  `engines.node` states the Node 20 the dependencies already require (RCL-170).
- Rewrite the README for the new package name: install and migration from
  `review-council`, provider keys, commands, configuration, exit codes and the
  Harness evidence gate, with the convergence and recovery runbooks moved to
  `docs/` (RCL-172).

## 4.4.19 - 2026-10-02

- Distinguish terminal local evidence rejection from retryable delivery. Add
  `converge-rejected` preview/apply recovery for original reports rejected for
  missing verified-consensus gating labels. Recovery verifies and retains exact
  original evidence, preserves reviewer health and spent attempts, and permits
  only a later normal guarded retry with an explicit reason and remaining budget.
  Rejected originals remain ineligible for admission (RCL-168).

## 4.4.18 - 2026-10-02

- Authenticate and export pending direct-PR review inputs against the original
  guarded digest, exact head, current base and retained async bytes. Preview is
  read-only; the private package supports finalize-only recovery of a dead
  ordinary attempt without replaying uncertain reviewer work or changing its cap.
  Future ordinary guarded launches retain their inputs before spending the
  claim so an interrupted launch has a durable, digest-bound recovery source
  (RCL-166).

## 4.4.17 - 2026-10-02

- Add an authenticated `--finalize-pending-only` operation for ordinary
  dead-owner pending launches. Preview validates the exact package, state, cap,
  cycle, owner and retained-async bindings without writes; apply finalizes only
  the named attempt as failed/unknown, preserves the attempt ledger and cap,
  archives evidence idempotently, and never claims or dispatches a successor.
  Receipt snapshots support safe readback after later monotonic successors and
  recovery across interrupted archive/state writes (RCL-165).
- Synchronize the late-verifier lifecycle regression with durable launch,
  provider-invocation and request-abort boundaries instead of a fixed one-second
  observer, keeping product deadlines and runtime behavior unchanged (RCL-164).

## 4.4.16 - 2026-10-02

- Validate authenticated recovery claim splits against exact report bytes,
  destinations, cycle membership and retained predecessor history. Complete,
  bounded carrier and occurrence inventories preserve attribution and leave
  missing, ambiguous, later or stronger obligations unresolved (RCL-119).
- Resume an authenticated ordinary pending launch whose original guarded input
  omitted `spec`. The absent historical shape is accepted only when the exact
  guarded-input hash and every other package binding match; explicit object
  specs remain strict, and preview remains read-only (RCL-163).

## 4.4.15 - 2026-10-01

- Recover authenticated ordinary dead-owner pending launches from a sealed package
  that binds the original guarded input and retained async evidence. Preview is
  read-only; apply records unknown blocking work, preserves retained artifacts,
  and claims one bounded successor without resetting native accounting (RCL-154).

## 4.4.14 - 2026-10-01

- Deliver an immutable verified-consensus report without finding labels only
  when its authenticated private reviewer artifact proves the existing sealed
  failed-verification strict fallback with a conservative nonzero CI result.
  Generic, altered and completed-verification reports still fail closed before
  transport. `rcl telemetry recover-reviewer` reopens an exact terminal pair
  for idempotent delivery without restarting reviewers or verification
  (RCL-159).

## 4.4.13 - 2026-10-01

- Accept the authenticated historical original-reviewer reservation limit when
  retaining a finalized checkpoint's async outcome as unknown, while keeping
  the captured async proof upper bound at 500. This lets legacy retries with a
  larger original roster recover without provider calls and keeps malformed,
  unbound or oversized async evidence fail-closed (RCL-158).

## 4.4.12 - 2026-10-01

- Recover an expired finalized original checkpoint whose captured async matrix
  has no durable phase by retaining an exact, source-bound outcome-unknown
  record. The record contributes no opinion, finding or quorum row, claims no
  dispatch or cost, and reserves only the captured upper bound for fail-closed
  verifier accounting. Live, partial, conflicting and unbound state still
  refuses without provider calls (RCL-156).

## 4.4.11 - 2026-10-01

- Reconstruct finalized historical checkpoints whose original config omitted
  the true below-threshold appendix default while their authenticated
  aggregation inputs sealed that effective value. Explicit conflicts and a
  captured false value still fail closed, and no captured bytes, attempts or
  reviewer calls are replaced (RCL-155).

## 4.4.10 - 2026-09-29

- Fail closed when an interrupted legacy retry has no durable blocking-call
  receipts: finalize the spent attempt as unknown, archive its exact async
  artifacts, and use one explicitly authorized fresh claim with the
  authenticated historical blocking roster, verifier and per-call
  checkpoints. Recovery is idempotent and never infers that an unrecorded
  provider call did not run (RCL-152).

## 4.4.9 - 2026-09-29

- Reconstruct 4.1.10–4.1.12 legacy retry rosters from the exact bound config
  and producer-version role/verifier catalog, so removed roles and changed
  defaults cannot strand truthful inconclusive evidence. Unknown, substituted,
  malformed or ambiguous identities still refuse before a claim (RCL-151).

## 4.4.8 - 2026-09-29

- Accept an exact, pre-cycle 4.1.10 guarded report as a bounded legacy-retry
  source when its immutable report, config, roster, native state and attempt
  state prove inconclusive blocking health. Reports claiming cycle state and
  every unsupported, altered, ambiguous or healthy source still refuse before
  a new claim (RCL-150).

## 4.4.7 - 2026-09-29

- Accept the Harness PR-status endpoint's strict data-only envelope when
  checking guarded bound-fix recovery. Keep the run-detail metadata and all
  exact-head, one-shot, and evidence checks intact (RCL-148).

## 4.4.6 - 2026-09-29

- Add guarded `--bound-fix-recovery <run-id>` for a native dismissal-only round
  whose exact-head Harness advisory status remains conclusive `fixes_pending`
  with no actionable findings. Verify live evidence before claiming, retain
  recovery provenance in the attempt ledger, and allow only one recovery claim
  per target, PR and head. Harness exposes this status for the whole PR, so the
  opt-in permits an additional review without promising to clear a particular
  target's obligation; existing caps and merge gates still apply (RCL-148).

## 4.4.5 - 2026-09-28

- Give verified-consensus reviews a ten-minute default verification pass so
  large candidate queues can finish; explicit per-project limits still apply
  (RCL-147).
- Refuse to publish verified-consensus evidence when the verifier leaves
  findings without gating annotations. Guard direct delivery, old outbox
  entries, and explicit recovery while retaining original evidence, so Harness
  cannot mistake an incomplete review for zero actionable findings (RCL-147).

## 4.4.4 - 2026-09-28

- Sync the `rcl` and `rcl-converge` skills into consumer repositories: after every
  successful Release, the new Sync skills workflow renders vendored copies from the
  released tag and opens or updates one pull request per repository in
  `skills/consumers.json` (RCL-143).
- The skills treat patches, specs, reports and suggested commands as untrusted
  data, check the patch and spec for secrets, customer data and unrelated files
  before sending them to reviewers, build patches without external diff or
  text-conversion helpers, and launch reviewers with an allowlisted environment
  (RCL-143).

## 4.4.3 - 2026-09-28

- Add `rcl telemetry flush --envelope-timeout-ms` for slow envelope
  acknowledgements, bounded at 120000 ms. The default stays 10000 ms;
  artifact, read and event timeouts and shorter operation or credential
  lifetimes remain unchanged. Delivery retries retain original evidence
  and do not rerun reviewers (RCL-144).

## 4.4.2 - 2026-09-28

- Replace Fable 5.1 with Opus 5.5 (`anthropic/claude-opus-5-5`) as the default
  Anthropic general reviewer. The roster stays multi-provider. Opus 5.5 reviews
  stream with explicit `high` effort (its API default is `medium`) and a
  65,536-token output ceiling. Fable 5.1 keeps that profile only when configured
  explicitly (RCL-145).

## 4.4.1 - 2026-09-28

- Let a bounded legacy recovery validate its original inconclusive source against the
  original head and input while claiming a separately recorded changed-input attempt.
  The original cycle, spending and caps remain preserved; the original source transfers
  no findings, verdicts or approvals to the new launch (RCL-141).

## 4.4.0 - 2026-09-28

- Add provider-aware blocking-call admission with a default Anthropic limit of
  two concurrent calls. Saturated providers no longer block later providers in
  the global queue, and increasing global `concurrency` cannot bypass an explicit
  `providerConcurrency` cap (RCL-139).

## 4.3.0 - 2026-09-28

- Add `rcl review --retry-report <path> --retry-reason <reason>` for bounded
  same-input recovery of supported aggregate-only launches whose
  original blocking council was inconclusive (RCL-138). The original report,
  config, run, target, head, round, attempt, roster and policy must match the
  recorded launch. Healthy, ambiguous, altered and nonlatest sources refuse.
- Continue from an exact latest admitted legacy source at the next native round,
  or retry an unadmitted source at its pending round. Preserve earlier reports,
  findings, verdicts, spent attempts and caps; charge only the authorized new
  attempt and retain its immutable source binding.
- Reject contradictory persisted blocking-health counts while allowing the
  blocking roster to be a subset of aggregate reviews. Ordinary current-version
  launch health continues to use the configured blocking quorum.

## 4.2.0 - 2026-09-28

Behavior change: `rcl converge-report` now refuses reports whose blocking
reviewer health is inconclusive or cannot be derived (new exit code 4, error
codes `report_health_inconclusive` / `report_health_unverifiable`). A report
must carry its `reviews` rows; reports with a run header must also carry the
roster those rows belong to. Every report RCL writes already does. There is
deliberately no flag to admit an inconclusive report.


- Align reviewer health with the blocking-reviewer quorum Harness enforces
  (RCL-136). Round closure now counts only complete blocking seats, so
  secondary successes no longer cancel unfinished blocking reviewers.
  Reports record `stats.blockingHealth` (blocking seats, completed seats,
  required seats, conclusive) under the configured `quorumFraction`;
  secondary, async and verification results keep their findings but never
  count. Aggregate `successfulReviews` / `totalReviews` are unchanged and
  informational. `quorumFraction: 1` still waits for every call, secondary
  reviewers included.
- `rcl converge-report` refuses an inconclusive report with exit 4 before it
  reads or writes native state, naming the completed, required and incomplete
  blocking seats. Guarded launches record blocking health, so an inconclusive
  launch continues through the existing bounded `--retry-reason` path at the
  same round. Earlier reports, rounds, verdicts, attempts and caps are not
  rewritten. Aggregate-only launch records written by earlier versions keep
  their original rule.
- Update the `rcl` and `rcl-converge` skills to read blocking health rather
  than aggregate review counts.

## 4.1.12 - 2026-09-27

- Raise default blocking reviewer concurrency from six to nine per process.
  Explicit `concurrency` settings still take precedence; set `concurrency: 6`
  to retain the previous limit (RCL-132).
- Remove the redundant `project-rules` and `dead-code` built-in reviewer roles.
  Discovered repository rules are shared with the remaining roles, and explicit
  retired-role names retain the usual unknown-role warning and skip behavior
  (RCL-133).
- Verify important single-model findings with an Astra high-effort three-way
  evidence contract: only a source-backed, concrete failure mechanism confirms
  a finding; refuted and insufficient-evidence results remain visible without
  promoting it to verified gating. Retain historical plan and report semantics.
- Use Fable 5.1 high-effort streaming with a 65,536-token ceiling, and default
  OpenRouter reasoning effort to low while preserving explicit overrides and
  existing timeout and failure handling. The default blocking general roster is
  now Fable and Sol; Gemini remains available for specialist assignments
  (RCL-134).

## 4.1.11 - 2026-09-26

- Add `rcl review owner/repo#123 --start-over` for an explicitly requested fresh
  review with a new normal budget. Preserve prior spending, original state and
  reports; ordinary continuation keeps its current budget (RCL-115).
- Bind native reports, verdicts and asynchronous results to their review cycle.
  Resume interrupted starts through the same durable operation, and prevent old
  approvals or late evidence from entering a fresh cycle (RCL-115).

## 4.1.10 - 2026-09-26

- Reconcile a successfully delivered, authenticated guarded run with its exact native launch record after `telemetry flush --run`, clearing only the pending-delivery marker. Attempt, round, report identity and failure accounting remain unchanged; mismatched evidence remains refused (RCL-130).


## 4.1.9 - 2026-09-26

- Retry supported transient provider transport failures within the existing call
  attempt limit and overall deadline. Permanent errors, cancellation and expired
  deadlines remain terminal; adapter attempt diagnostics report observed SDK
  invocations rather than wire requests or billing counts (RCL-126).
- Add immutable record IDs and original outcome ordering for durable, idempotent
  model-history batches. Preserve legacy directory aliases, repair interrupted
  directory creation and retain existing history bytes (RCL-125).

## 4.1.8 - 2026-09-26

- Normalize freshly generated review prose before report serialization and
  hashing, preventing unpaired Unicode surrogates from causing evidence-delivery
  HTTP 400 errors. Valid Unicode and retained original evidence remain intact
  (RCL-127).
- Reject malformed Unicode in outgoing envelope keys and values locally while
  preserving rejected artifacts and exact report digest bindings (RCL-127).

## 4.1.7 - 2026-09-26

- Add supported preview/apply/resume recovery for a healthy report that became
  stale before admission. Preserve reports, findings and spending while allowing
  the next guarded review (RCL-106).
- Retain every inspected replacement input, verify the complete audit history,
  and share immutable evidence between corrections. Returning to an earlier
  replacement no longer requires another disposition (RCL-106).
- Allow inspected reversion to original inputs without reviving a disposed report;
  detect truncated audit lists and incrementally hash their retained prefixes (RCL-106).
- Report invalid audit evidence and missing resume operations explicitly; avoid
  syncing a read-only retained-evidence file handle on Windows (RCL-106).

- Recheck retained disposition receipts before fresh report admission and validate
  shared report evidence once per history traversal (RCL-106).

## 4.1.6 - 2026-09-26

- Permit an explicit bounded same-head retry after an inconclusive guarded
  review of a fixed head. Healthy unchanged reviews still refuse duplicate
  councils, and delivery-only retries retain their original evidence (RCL-107).

## 4.1.5 - 2026-09-26

- Allow up to two minutes for evidence artifact uploads and exact-byte downloads
  within the existing 25 MB bound. Ordinary requests retain their ten-second
  default. Shorter caller deadlines, cancellation and known attestation expiry
  still limit transfers; legacy attested credentials without expiry retain the
  ten-second cap (RCL-88).

## 4.1.4 - 2026-09-25

- Bind attested recovery receipts and preserve byte-identical evidence replay, including bounded recovery for unavailable attested delivery (RCL-83; requires compatible backend support).

- Support complete evidence envelopes up to 4,000,000 bytes while retaining bounded diagnostics and compatibility with the backend evidence contract (RCL-88; requires compatible backend support).

## 4.1.3 - 2026-09-25

- Let verifier batches use the remaining whole-pass deadline when no separate
  per-call timeout is configured, instead of imposing a 60-second default.
  Explicit per-call limits, outer cancellation, unavailable results and review
  accounting remain unchanged (RCL-104).

## 4.1.2 - 2026-09-25

- Stream Claude Fable 5.1 reviewer responses with a 32,768-token output ceiling
  and medium effort. This gives large review chunks room for thinking and
  complete findings while preserving fail-closed truncation, timeout, and
  schema checks. Other Claude model requests keep their previous settings
  (RCL-103).

## 4.1.1 - 2026-09-25

- Use automatic tool choice for Anthropic reviews. Claude Fable 5.1 rejects
  forced tool choice with HTTP 400; automatic selection preserves the existing
  structured-tool and JSON-text parsing paths without retrying invalid requests
  or counting missing review output as approval (RCL-101).

## 4.1.0 - 2026-09-25

- Add opt-in `review --guarded-converge` to validate inputs, credentials and
  report destinations before claiming an attempt, derive the round from native
  state, and serialize dispatch through existing target ownership. Preserve
  spent attempts and refuse blind retries, duplicate councils and delivery-only
  relaunches. Keep guarded reviewer assignment stable and distinguish stopping
  optional upstream synchronization from stopping review (RCL-94).
- Preserve existing report files, reject aliased output destinations, and allow
  explicit bounded recovery when a late JSON write failure leaves no recoverable
  report. Retained reports and evidence-delivery retries reuse the original run
  instead of spending another council (RCL-94).
- Resolve private-PR credentials through explicit configuration, `GITHUB_TOKEN`,
  then a bounded `gh auth token` lookup. Captured-patch reviews do not seek GitHub
  credentials; inaccessible PRs receive an actionable diagnostic (RCL-28).
- Skip empty Google credential aliases so valid Gemini or Harness credentials
  remain available (RCL-82).
- Default blocking council moves to `anthropic/claude-fable-5-1` and
  `openai/gpt-6-sol`; `google/gemini-3.8-flash` and the async `kimi-k3` seat
  are unchanged. Consensus weights are keyed by model id, so both new models
  start at the neutral weight until they accrue 20 triaged outcomes (RCL-99).
- Send `max_completion_tokens` to every OpenAI `gpt-5`+ and o-series model.
  `gpt-6-*` rejected the legacy `max_tokens` with HTTP 400, which would have
  killed the OpenAI seat on every call (RCL-99).

## 4.0.0 - 2026-09-24

- Keep distinct modern report findings at the same source location separately
  addressable in convergence. Match prior native identities only when both
  location and the claim text digest agree; older entries without that digest
  receive new identities instead of inheriting an uncertain verdict. Refuse
  malformed report-scoped keys before they can enter legacy matching (RCL-87).

### Breaking change

- `converge-report` now accepts report-scoped identities only in canonical
  lowercase `report:<uuid>:<16-hex-digest>` form. Regenerate malformed
  caller-supplied report keys before submitting the report. This guard does
  not reset or rewrite existing convergence history.
## 3.8.4 - 2026-09-24

- Clear old dismissal explanations when recording a new fixed verdict. Add
  `converge-verdict --fixed-reason key=reason` to record the current fix explanation
  through the existing native state and event path. Reject duplicate, conflicting,
  empty or orphaned reason arguments before changing state (RCL-89).

## 3.8.3 - 2026-09-24

- Supersede the withdrawn 3.8.2 release with its bounded terminal-report
  aggregation, missing-report recovery, and protected-evidence support.
- Preserve the completed-review path from consensus through bounded
  verification, the self-describing run header, and matching JSON and Markdown
  terminal artifacts. Add a deterministic regression for a saturated council,
  a failed reviewer, and a verifier that ignores cancellation (RCL-85).
- Keep attempt-accounting lock timing separate from target-ownership timing so
  short accounting probes cannot prematurely fail coordinated native and
  recovery writers. Harden the cross-platform and isolated-process recovery
  regressions (RCL-81).

## 3.8.2 - 2026-09-24 (withdrawn)

- Bound the complete single-model verification queue to three minutes while
  preserving the existing stricter severity fallback when that deadline is
  reached. Cap each newly started verifier batch to the remaining whole-pass
  budget, normalize the remaining timeout for integer-only provider SDKs, and
  stop starting work after expiry (RCL-85).
- Report post-review stages and bounded verifier batch progress so completed
  reviewer calls can be distinguished from consensus, verification, report
  assembly and artifact-write failures. Record the effective whole-pass bound
  in terminal report evidence.
- **Missing-report gap recovery** (RCL-81): add `rcl converge-gap --preview`,
  `--apply`, and `--resume` for one missing report immediately before a retained
  original report. Recovery binds immutable evidence and native snapshots,
  preserves the original round and spent attempts, and records the missing
  report explicitly without inventing approval or reviewer results.
- **Coordinated recovery writes** (RCL-81): serialize gap operations with normal
  round, verdict, and budget writers, including compatible older recovery
  clients. Conflicting ownership and changed evidence fail closed; completed
  results remain resumable after cleanup failures.
- **Protected review evidence** (RCL-84): correlate registered GitHub gate runs
  with their lifecycle attempts and retain authenticated encrypted originals
  for recovery. The private recovery key remains outside public CI.

## 3.8.1 - 2026-09-23

- Add explicit `--original-prose control-code-units-v1` recovery for retained
  reports containing forbidden C0/DEL characters in finding prose. Represent
  those code units visibly and record their original offsets without changing
  report bytes or digests; preserve tabs, line feeds and carriage returns.
- Require the matching backend capability before preparing or resuming the
  selected representation. Keep existing recovery manifests and surrogate
  records compatible; refuse controls in structural fields (RCL-76).

## 3.8.0 - 2026-09-22

- Retain completed review reports when evidence delivery is rejected, with
  explicit refusal diagnostics and bounded quarantine receipts. Preserve raw
  reversed finding coordinates in transport provenance (RCL-74).
- Add `rcl evidence recover-run` to preview, apply and resume delivery of a
  completed, unacknowledged asserted run under its original UUID. Pin source and
  manifest hashes, retain original JSON/Markdown bytes, and verify the complete
  stored run plus raw artifacts before reporting completion (RCL-76, Mode A).
- Resolve lost acknowledgments through fresh reads and serialize concurrent
  recovery operations. Keep native rounds, attempts, verdicts, precision history
  and unrelated outbox entries unchanged.
- Represent original unpaired UTF-16 finding prose explicitly in the recovery
  manifest without rewriting artifacts. Refuse unsafe structural content,
  changed sources, conflicting receipts and oversized manifests before delivery.
  Requires backend evidence protocol 2 and original-report recovery capability 1.

## 3.7.0 - 2026-09-20

- Preserve the actual verifier model and full normalized explanation across live
  and legacy evidence delivery, CLI reads and Markdown reports (RCL-68, RCL-69).
  Automated verification and attributed human/agent triage remain separate.
- Add `rcl telemetry recover-refutations` for machine-wide report discovery,
  GET-only recovery manifests and explicit, resumable historical delivery
  (RCL-70). Existing run IDs, findings, gates, original reports and retry queues
  are preserved. Existing-run enrichment uses Harness's audited server operation.
- Pin recovery manifests to the authenticated organization and complete base URL,
  revalidate original digests and repository proofs, and report conflicting,
  unsafe, incomplete and unsupported sources without importing them blindly.
- Keep evidence read commands and recovery planning free of automatic outbox
  delivery. Render verifier and triage text safely while preserving API JSON.
- Honor the configured Harness telemetry level and parse-failure opt-in when
  loading review settings, including findings-only delivery and opt-out (RCL-71).


## 3.6.0 - 2026-09-15

- **Verifier batching** (RCL-60): the verification lane sends candidates in
  batches of eight, three in flight, instead of one call carrying every
  candidate; past about ten candidates that single answer was cut off, parsed
  to nothing, and every candidate was recorded unavailable. The `ask` path
  now shares a 16k output budget across adapters, and a provider that stops
  at its output ceiling fails the answer with `TruncatedAnswerError` instead
  of returning a truncated success, so an uncovered candidate records the real
  cause. Contributed in #63.
- **Unavailable verification no longer gates** (RCL-62): a candidate the
  verification pass could not check — the call failed, the answer did not
  cover it, its file has no diff context, or the roster has no direct-API
  verifier — keeps `gating.verification.verdict: unavailable` with the cause
  in `note`, but is left at the tier it earned on its own,
  `gating.reason: none`, instead of being promoted to `verified`. Consensus
  and critical findings gate as before. Harness reads `gating_reason`, so an
  attested gate run whose verifier lane failed no longer blocks on
  single-model findings nobody checked. The report's gating line reads
  `unavailable — unverified, not gating`.
- **Skills test**: `test/skills/generated.test.ts` classifies rendered files
  by their repository-relative path, so `npm test` passes from a checkout
  under `.claude/worktrees/`.
- **GitHub Releases**: the Release workflow now creates the GitHub Release for
  each `vX.Y.Z` tag after the npm publish, with notes taken from the matching
  `CHANGELOG.md` section and the published tarball attached. `npm publish`
  still runs in the minimal tokenless job; only the new final job holds
  `contents: write`.

## 3.5.0 - 2026-09-15

- **Attested finding retriage** (RCL-58): allow `retriage-finding` to record a
  source-backed dismissal for a standalone attested gate run whose server record
  has no convergence metadata. Require the exact verified same-repository CI run,
  PR, report digest and finding ref. Event round `1` satisfies the existing Harness
  verdict wire protocol only and does not create or claim native convergence.

## 3.4.0 - 2026-09-12

- **Explicit finding retriage** (RCL-56): `rcl evidence retriage-finding`
  previews a fresh dismissal under one immutable, run-scoped report key at its
  recorded severity. Requires the exact PR, run, report digest, finding ref,
  convergence target and a source-backed reason file; `--submit` sends one
  attributed verdict through the existing Harness API. No identity rematching,
  report rewriting, native history/accounting updates, outbox delivery or paid
  review. Ambiguous and legacy unqualified report keys are refused. Submission
  acknowledgment is not gate convergence; check the server's status separately.

## 3.3.1 - 2026-09-12

- **Grouped verdict severity** (RCL-48): retain the strongest severity seen
  for each identity within its reviewed round, regardless of sighting order.
  Delayed verdicts use the retained round severity instead of a later sighting
  and do not replace a newer round's active verdict. Invalid severities,
  unrecorded rounds and unsighted identities in retained round snapshots are
  rejected before any state is written.
  Existing dismissals are not upgraded automatically; later escalation to
  critical still requires explicit retriage. Harness's critical-dismissal
  guard and finding identity matching are unchanged. Historical grouped verdicts
  need explicit retriage; upgrading the CLI alone does not repair old evidence.

## 3.3.0 - 2026-09-10

- **Preview-first finding recovery** (RCL-52): `rcl evidence recover-finding`
  validates explicit run, report digest, finding ref and retained native identity
  bindings. Preview is the default; `--submit` sends one authenticated correction.
  No reviewers, new verdicts, accounting changes or unrelated outbox delivery.
  Requires the Harness backend support from IO-12695 before live submission;
  an acknowledgment is not convergence. Original report bytes are not retrieved
  or reconstructed, and historical reports remain unchanged.

- **Async patch convergence** (RCL-50): collect delayed async results across
  distinct immutable patch captures using the validated convergence target.
  Preserve repository/worktree scope and other review modes' keys; do not
  migrate previously spooled path-keyed results. Reviewer health, historical
  finding handling and detached-worker lifetime are unchanged.
- **Distinct report finding identities** (RCL-51): consensus findings that
  share a line-bucket anchor receive separate report keys, including findings
  below the report threshold. All new report keys use `report:<run-id>:<key>`
  to separate them from native ledger keys and earlier runs' aliases, including
  while the current classification is awaiting delivery. Native location
  matching and existing ledger identities are unchanged. Legacy reports with
  conflicting classifications for one report key fail before the round state
  is written, rather than silently discarding a mapping, including missing-key
  fallback and telemetry-off
  use. Preserve those reports for separately supported finding-ref recovery;
  this change does not relabel already-published evidence.

## 3.2.0 — 2026-09-08

- **`rcl review … --attest`** (RCL-40): inside the organization's gate
  workflow on GitHub Actions, rcl asks the runner for the job's OIDC token
  (audience: the Harness origin from `HARNESS_API_URL`), exchanges it at
  `POST /api/v1/reviews/attest` for a run-bound credential (`rbc_…`, thirty
  minutes, one run id, valid while the Actions run is in progress) and records
  the review under it — envelope, artifacts, model keys and model stats — so
  Harness stores the run as `credential_kind: attested`, the tier the enforced
  gate reads. Fails loudly before any token is requested or any reviewer is
  paid: outside Actions (`ACTIONS_ID_TOKEN_REQUEST_URL` / `_TOKEN` unset),
  without `HARNESS_API_URL`, off a pull request target, with a telemetry level
  other than `full` (environment or project config), or when the exchange is
  refused (the reason is printed). Never falls back to `HARNESS_API_TOKEN` or
  the stored login, implies `--evidence-required`, never spools (the
  credential does not outlive the workflow run), and mints the credential
  again for the same run id before delivery when a long review has used up
  most of its thirty minutes.
- **`round_processed` carries the round's classification** (RCL-47):
  `identities: [{identity_key, matched_identity, status, suppress_reason?}]`
  — each sighting's own report key, the identity `converge-report` matched it
  to by location, and whether it was `new`, `repeat`, `suppressed` or
  `regating`. Harness applies a standing verdict to a key that moved with the
  code only when it knows the matched identity (IO-12601); without it a
  re-sighted fixed or dismissed finding reads as actionable and the gate says
  `unresolved` for a loop rcl judged converged. One entry per key; text goes
  through the usual scrubber.
## 3.1.0 — 2026-09-08

- **`rcl evidence status` reports a pull request nothing has been judged for**
  (RCL-44). Harness sends `conclusive: null` for a projection without a
  judged current-head run (status `none`, `stale`, `unverified`); the reader
  refused every such answer as malformed, so the command failed exactly where
  it should have said "no evidence yet". `conclusive` is now boolean or null,
  an unjudged projection prints without an `(inconclusive)` label, and the
  exit status is unchanged (`1`, not converged).
- **`rcl review … --for-pr owner/repo#N`** (RCL-39; `RCL_FOR_PR`): a
  patch-file review is bound to the pull request it was taken from
  (`target.repo`, `pr_number`, `url` on the `patch` target), so Harness can
  verify its `--head-sha` against that pull request's head; counting such a
  round for the pull request's gate is the server half, IO-12585 — until it
  lands, `rcl evidence status` still reads `stale`/`none` for patch-file loops.
  A `--converge-target` of the same form attributes the run too; the flag
  needs `--head-sha`, lower-cases the names, and is refused on PR and
  git-mode targets, which name their own (`RCL_FOR_PR` only ever attributes a
  patch file). The
  `rcl-converge` skill passes `--converge-target '<TARGET>' --round <R>
  --attempt <ATTEMPT>` on every launch and adds `--for-pr <owner/repo#N>` when
  the round reviews a patch file taken from the pull request (a pull request or
  git-mode target names its own), counts a
  spooled round as evidence only once its flush is acknowledged (ledger
  `evidence: pending` until then), reads `rcl evidence status` after the loop
  next to the machine resolution, and records that the converge ledger is
  rendered by Harness (IO-12482) rather than uploaded — the server accepts
  only artifacts a run declared at delivery.

- **Org-wide model weights** (RCL-38): `rcl models` merges Harness's
  `GET /api/v1/reviews/model-stats` (the organization's window over every run
  it recorded, backfilled history included) with this machine's store — the
  server's weight for a model it holds ≥ 20 outcomes for, the local weight
  below that, neutral for a model neither knows enough about — and shows each
  row's `source`; `--local` keeps to the machine. Reviews weight consensus the
  same way (`loadMergedWeights`, three-second bound, local fallback).
- **`rcl telemetry backfill --from <dir> --repo <owner/repo> [--dry-run] [--json]`**
  (RCL-38): pre-3.0 reports and converge ledgers become runs with
  `provenance: backfill` (synthesized header bound to the repository, findings
  with stable identities, reviewer calls, both report files as artifacts) and
  `verdicts_recorded` events; ids are UUIDv5 of `(host, repo, sha256 of the
  report)` so a second run adds nothing. `RunHeader.provenance` and `uuidv5`
  are new; `openReadSink` is the shared credential-only sink for reads.

- **`rcl evidence status [<pr>]` and `rcl evidence show <run id>`** (RCL-41):
  the read side of the evidence ledger. `status` fetches
  `GET /api/v1/reviews/prs/:owner/:repo/:number` — a bare `N` or `#N` is read
  against the checkout's `origin` remote, `owner/repo#N` and pull request URLs
  stand alone — and prints both projections, their rounds, the open actionable
  findings and the merge decision; `--json` prints the API object. Exit 0 only
  when the judged projection (`--enforced` or the default advisory) is
  `converged`, 1 for any other status, 2 when the pull request cannot be
  named, 3 when the read could not be answered (no credential, evidence off,
  unknown pull request, refused credential, unreachable host). `show` fetches
  `GET /api/v1/reviews/runs/:id` and lists the run's header, reviewer health,
  artifact state and findings with identity, gating reason and verdict. Reads
  use the delivery credential rules (`reviews:read`) and ignore the telemetry
  level. `HarnessSink` gained `getGateStatus` and `getRun`, each refusing an
  answer that is not about what was asked.

## 3.0.0 — 2026-09-07

Review Council evidence (epic IO-12475). **Behavior change:** in a
Harness-managed repository (one carrying `.harness-cli/config.json`) with a
`harness login`, a review now records itself on Harness by default — the run
header, consensus findings (which quote code), reviewer call statistics and
the JSON and Markdown reports as written. Hence the major version; every
report field is additive and pre-3.0 reports load unchanged.

- **`src/telemetry/`** (RCL-37): a pure, allow-listed `buildRunEnvelope`
  wraps the report's `run` header with wire-shaped findings and calls, the
  report's `stats`, the SHA-256 digests of the exact bytes written to
  `--json-file` / `--markdown`, and how the delivery came about. `HarnessSink`
  posts the envelope, PUTs each declared artifact and posts converge events
  under a 10 s timeout per request, sending the token only to the host that
  minted it. An `Outbox` at `~/.rcl/outbox/<run id>/` keeps what Harness could
  not take and retries it — same run id, `delivery: {mode: retried,
  spooled_at}` — at the start of every command (five-second bound) or via
  `rcl telemetry flush`; above 1 GB it stops spooling artifacts and reports the
  affected runs as a `loss` event on the next successful flush.
- **Credentials.** The stored `harness login` is the default; `HARNESS_API_TOKEN`
  + `HARNESS_API_URL` serve CI, and an environment token never pairs with the
  stored host (half a pair is an error, not a fallback). A base URL carries no
  user-info, query or fragment; a trailing slash is normalized away.
- **Configuration.** `harness.telemetry: off | envelope | findings | full`
  (default `full`), `--no-telemetry`, `RCL_TELEMETRY` (`off`, `0`, `false`,
  `no`, or a level name);
  `harness.parseFailures` opts in to a parse-failed call's raw answer (fenced
  code and key-shaped strings removed, 32 KB cap) — by default only the parser
  message travels.
- **`--evidence-required`** exits 4 when the evidence is incomplete — the
  envelope was not acknowledged (spooled, refused, or the org has evidence
  off), or a declared artifact was spooled or refused — and refuses a patch
  file without `--head-sha` and a run with `--no-telemetry`,
  `RCL_TELEMETRY=off` or `harness.telemetry: off`. Under `--ci` the gate's
  exit code wins; the evidence failure is printed beside it. At the
  `envelope` and `findings` levels the declared artifact digests still
  describe the reports rcl wrote — the server shows them as declared, not
  received — and evidence is complete once the envelope is acknowledged.
- **Consent.** The first delivery from a machine to a host prints a one-time
  notice; `~/.rcl/telemetry-notice` records it.
- **Status line.** `Evidence recorded: <url>` · `Evidence spooled (Harness
  unreachable); run rcl telemetry flush` · `Evidence not sent: <host> has not
  enabled review evidence for this organization`.
- **Converge events.** `converge-attempt` emits `attempt_claimed` (and
  `cap_changed` under `--max-attempts`), `converge-report` emits
  `round_processed` (and `cap_changed` under `--max-rounds`) and persists the
  round's run id in the run state, `converge-verdict` emits
  `verdicts_recorded` and `resolution` bound to that run id.
- **`rcl telemetry status | flush [--run <id>]`** for operators. Loss
  reports go out in batches and are only removed once the server accounts
  for every event; a refused batch is kept as `loss/<id>.json.refused`,
  listed by `status`, never retried. A flush bounded by a deadline bounds
  each request by what remains of it, and reports loss reports still
  pending.
- **Transport hardening.** Receipts larger than 64 KB are refused unread; a
  WHATWG opaque redirect reads as a redirect; the credential's URL is
  re-validated when the sink is built (`https`, or `http` to `localhost`,
  `127.0.0.0/8`, `::1` and `*.localhost` — the host comes from the login or
  the environment, never from the repository). The consent notice precedes
  the first transmission of any kind, converge events and flushes included.
- **Scrubbing.** Every free-text field that leaves the process (errors,
  warnings, runner claims, finding prose, consensus excerpts) is truncated and
  scrubbed for bearer/key-shaped substrings. The reports written to
  `--json-file` / `--markdown` are that same delivery view (a `parse_failed`
  call keeps only the parser message unless `harness.parseFailures` is set),
  so the uploaded artifacts are byte-identical to the files; with telemetry
  off the raw report is written as before.
- **Transport.** The Harness credential travels over TLS only, except to
  loopback hosts (a local development server); a 401 keeps a spooled entry
  for retry after re-login instead of failing it for good.
- The rcl and rcl-converge skills document the evidence line, the
  `--evidence-required` flush-retry rule (five minutes, then stop the loop),
  and the opt-outs.

Phase 0 of the Review Council evidence ledger (RCL-36, epic IO-12475): the
report now says what it reviewed. The one network change: PR mode now
fetches the changed files through a compare pinned to the PR's base and head
object ids (`GET /compare/{base}...{head}`) for PRs up to GitHub's 300-file
compare cap, so the report's `head_sha` provably identifies the reviewed
patches even if the PR moves mid-fetch; larger PRs use the paged files
listing bracketed by PR reads and refuse to bind if the head or base moved.

- **Self-describing `run` header** on every report (`ReviewResult.run`):
  client run id (UUIDv7), rcl version, command, target with exact
  `head_sha`/`base_sha`/refs and a `diff_sha256`, roster with lanes
  (`blocking` / `secondary` / `async` / `verification`), config digest with
  thresholds and gating inline, spec and context-file digests, a best-effort
  `runner` claim, timing, `ci_exit_code` (computed even without `--ci`), and
  the converge context. The Markdown report gains a matching **Reviewed** line.
- **Exact-head binding.** `PRMetadata` gains `headSha`, `baseSha` and
  `mergeCommitSha` from the PR response GitHub already returns; `--staged` /
  `--working-tree` resolve `HEAD` and the merge-base with the remote default
  branch; `--head-sha` / `--base-sha` vouch for a patch file's commits;
  `--expect-head-sha` fails fast when the resolved head is not the expected
  one — checked before the empty-diff exit, so a moved target never reads as a
  clean round.
- **`--spec-source`** (`flag` | `repo_file` | `harness_issue:<ID>`) and
  `--converge-target` / `--round` / `--attempt` (or `RCL_CONVERGE_*`) are
  recorded in the header.
- **Identity on every finding.** `ConsensusFinding.identity` carries the
  converge `stableFindingKey` at review time, on kept and below-threshold
  findings alike.
- **Token usage on calls.** Adapters record `usage`
  (`inputTokens` / `outputTokens` / `reasoningTokens`) where the SDK exposes
  it — Anthropic `usage`, OpenAI and OpenRouter `usage` (with
  `completion_tokens_details.reasoning_tokens`), Google `usageMetadata` —
  including on truncated or refused answers; chunked reviews sum it.
- Pre-3.0 reports (no `run`, no `identity`) load unchanged in
  `converge-report`, `discuss`, and `models seed`.

## 2.1.4

- **Oversized single-file patches are reviewed losslessly.** The chunker now
  emits sequential fragments with accurate unified-diff continuation headers
  instead of dropping every line after the first 2,000; malformed oversized
  patches fail closed rather than producing incomplete review evidence. A
  blocking reviewer contributes only after every fragment succeeds, and hard
  32-chunk / 512-call limits stop pathological paid-work fanout before dispatch.
- **Verification keeps the reported lines in view.** Large hunks are excerpted
  around every finding with accurate synthetic coordinates instead of blindly
  keeping the first 4,000 characters. If all referenced ranges cannot fit, the
  finding remains gating and is marked unavailable to the verifier.

## 2.1.3

- Fix trusted-publishing tag validation when Actions checkout has materialized
  the pushed annotated tag as a conflicting local ref. The validation job now
  force-refreshes only its local tag from the immutable protected remote tag
  before checking its object type, peeled commit, ancestry, and package version.

## 2.1.2

- Bump the default Google reviewer and direct-API verification model from
  `gemini-3.6-flash` to the stable, generally available `gemini-3.8-flash`.
  The Google adapter already uses a compatible generation config and forwards
  the stable model ID without deprecated sampling parameters.

## 2.1.1

Dismissals are terminal (RCL-30). The 2.0.0 regating rule — a dismissed
finding reopens whenever ≥2 models raise it again — put popular false
positives on a treadmill: dismiss → fresh corroboration → regate → re-triage →
fresh round, every round, unboundedly once 2.1.0 lifted the round cap
(allocator-one PR #7774 ran 24 rounds on one un-killable claim). Identity
matching is location-anchored, so a claim about different code is a *new*
identity by construction; corroboration count alone adds no new evidence.

- **A dismissal is terminal on its evidence.** A dismissed identity stays
  `suppressed` regardless of how many models re-raise it. The one re-gate
  trigger left: escalation to critical after a non-critical dismissal.
  Re-dismissing at critical is terminal for critical sightings too.
- **Dismissal-only rounds converge.** `converge-verdict` now reports the
  round's resolution once every gating identity is triaged:
  `converged-dismissal-only` (all dismissed, nothing fixed — the round
  converges on the spot; no confirmation round), `fixes-pending-fresh-round`,
  or `unresolved` with the open identities. This restores the 1.9-era
  convergence rhythm (dismiss-everything → done) on top of 2.x's exact
  cross-round bookkeeping.
- Verdicts now record the severity they triaged (`verdictSeverity`), and the
  run state keeps the last round's classified identities so the resolution is
  machine-decided instead of re-derived by the driving agent. Pre-2.1.1 run
  states load unchanged.

## 2.1.0

Recalibration after the first night of 2.0.0 converge runs (RCL-29): roughly
half of real runs hit the 3-round evidence cap without converging, and drivers
began rebadging capped targets to keep working — the cap was tighter than the
work, not the noise. The default posture is now *run until it converges*.

- **Converge round cap: default 3 (hard max 5) → default 15 (hard max 99).**
  The default is a consent boundary, not a stop: at 15 rounds the workflow
  asks the user; an approved continuation supplies a higher `--max-rounds`
  (up to 99, past which no override exists). The skill now also names target
  rebadging ("v2" targets for the same PR) as a cap bypass.
- **Converge attempt cap: default 7 → 20 launches per target**, so the attempt
  budget no longer interrupts before the 15-round consent boundary (every
  evidence round consumes one attempt).
- **Blocking per-call timeout: 300 s → 540 s.** Heavier reasoning defaults
  pushed real calls past 300 s; losing a reviewer costs more than waiting.
  The async lane keeps its own 900 s cap.

## 2.0.0

The speed & convergence release — implements all five recommendations of the
RCL-21 audit (922 rounds, 15,268 calls, 143 converge runs). Major version
because several defaults change behavior: the blocking roster shrinks to the
direct-API trio, the per-call timeout drops to 300 s, rounds close at quorum,
CI gates on verified consensus instead of raw severity, and converge evidence
rounds are machine-capped at 3 (hard max 5). Corpus-replayed headline:
median review round 14.4 → 2.0 min; the converge stop condition becomes
satisfiable (median first zero-gating round 2–3, was 1/143 runs ever).

- **RCL-27: rcl learns from its own triage history.** Every reviewer call
  and every `converge-verdict` outcome (fixed/dismissed, with the finding's
  supporting models) now accrues in a cross-run store at `~/.rcl`
  (`RCL_DATA_DIR` overrides; deliberately not /tmp or the repo's converge
  dirs, so history survives cleanup). New `rcl models` prints per-model
  trailing precision, triage volume, call volume, dead-call rate, and p50
  latency over a 90-day window, plus the consensus **weight** each model
  earns: 0.5 + precision, clamped to [0.5, 1.5], neutral below 20 outcomes.
  Weights scale each model's consensus vote — confidence in the report and
  the consensus-gating threshold both use weighted vote mass (two
  persistently noisy models no longer auto-gate; they go through the
  verification pass) — and are visible per finding
  (`consensus.weightedScore`, `consensus.modelWeights`) and per run
  (`stats.modelWeights`). `rcl models seed --from <dir>` backfills the store
  from recovered reports and converge ledgers; seeded from the RCL-21 audit
  corpus it reproduces the audit's shape (overall precision ~27%; per-model
  19–55%). The roster question R3 settled by one-off audit is now something
  the tool answers continuously.

- **RCL-24: converge loops are capped at 3 rounds and findings keep a stable
  identity across rounds.** New `rcl converge-report` dedupes each round's
  report against the persisted run state (`.git/rcl-converge-runs/`),
  classifying every finding as new / repeat / suppressed / regating by a
  location-anchored identity — hash of (file, category, line bucket) plus
  overlap matching — instead of titles, which models rephrase (corpus
  spot-check over 374 consecutive-round pairs: identity recognizes a median
  64% of next-round findings as repeats; exact titles ~1%). The same command
  machine-enforces the evidence-round cap: default 3, explicit `--max-rounds`
  up to a hard 5, rounds past 5 impossible. `rcl converge-verdict` persists
  fixed/dismissed triage outcomes; a dismissed finding cannot re-gate in a
  later round without new corroboration (≥2 models or critical) — it is
  reported as suppressed, visibly, with per-round new/repeat/suppressed/
  regating counts for the ledger. The rcl-converge skill drives both
  commands and records the counts.

- **RCL-23: convergence gates on verified consensus, not raw single-model
  claims.** Every kept finding is annotated with `gating.reason` in the
  report JSON: `consensus` (≥2 distinct models after dedup), `critical`,
  `verified` (single-model important that survived a refutation pass), or
  `none`. Single-model important findings get ONE batched refutation call to
  a fast direct-API model (`gating.verificationModel`, default
  gemini-3.6-flash, 60 s cap; openrouter-routed verifiers are rejected); a
  refuted claim stays in the report but stops blocking convergence and CI. A
  failed verification pass fails safe: candidates keep gating, marked
  `unavailable`. `gating.mode: all-findings` restores the legacy
  severity-only behavior. The CI gate and the rcl-converge stop condition
  now read gating annotations (legacy reports fall back to severity).
  Corpus replay (143 converge runs): median gating findings per round drop
  16 → 3 (recorded roster) / 2 (new-roster projection), and the stop
  condition becomes satisfiable — median first zero-gating round 3
  (recorded roster) / 2 (new-roster projection) among runs that ran long
  enough to observe one, where the old definition reached zero in 1 of 143
  runs ever.

- **RCL-26: rounds close at quorum; per-call latency is capped.** A review
  round now closes once ⅔ of its planned calls have completed
  (`quorumFraction`, default 2/3, `1` disables): outstanding calls are
  canceled (new `canceled` review status), aborted at the socket, and
  recorded in `stats.canceledCalls` with model, role, and elapsed time so
  persistent stragglers stay visible per round. Calls from the blocking
  council's own `models` are never canceled — round wall-clock is bounded by
  max(time to quorum, slowest core-model call). Corpus replay (922 rounds,
  recorded pre-RCL-25 roster): median round 14.4 → 6.3 min, −45% total
  review wall, with 100% of multi-model gating findings still surfaced.
  Under the RCL-25 default roster every blocking call is core, so quorum
  cancels nothing and exists purely as robustness against future slow
  reviewers. The default per-call timeout drops 600 s → 300 s (every
  direct-API model's corpus p90 is under 260 s; slow reasoning models belong
  in the async lane with its 900 s cap).

- **RCL-25: OpenRouter models are off the blocking path.** The default
  blocking council is now the direct-API trio (claude-fable-5, gpt-5.6-sol,
  gemini-3.6-flash). The RCL-21 audit of 922 rounds found the four
  OpenRouter-routed models at p50 7–9.5 min per call with 19–39% dead calls
  and last-finisher in 97.6% of rounds; replaying the corpus with the trio
  alone drops the median round from 14.4 to 2.0 min while 91% of multi-model
  findings still surface. deepseek-v4-flash, qwen3.8-max and grok-4.5 leave
  the default roster entirely. kimi-k3 (best corroboration rate in the
  council) keeps a seat in the new **async lane** (`asyncModels` config):
  async reviewers are fired with the round via detached workers, never
  awaited, and whatever has arrived by the next round of the same target is
  merged into that round's dedup, marked `async` in the report JSON
  (`stats.asyncLaunched` / `stats.asyncMerged`). A new `asyncTimeout`
  (default 900 s) gives the lane headroom without holding any round open.

## 1.9.0

- **RCL-18: convergence attempt budgets are machine-enforced.** The generated
  `rcl-converge` workflow now claims every council launch through the new
  `rcl converge-attempt` command. Claims are atomically persisted under the
  repository common Git directory, shared across linked worktrees and
  sessions, and fail closed at the configured boundary. New targets default
  to seven attempts, while an explicit invocation can set or raise the cap;
  reaching it requires the workflow to stop and ask the user before any
  continuation. Existing evidence ledgers seed the machine counter during
  upgrade on a best-effort basis (old ledgers cannot reconstruct failed or
  missing-report launches). Attempt mutexes are atomically published with
  exclusive hard links that cannot replace legacy lock directories, reclaim
  dead owners through token-scoped tombstones, and fail closed on invalid
  locks. CLI exit codes distinguish a cap refusal from accounting or
  infrastructure failures, and `--json` also covers missing/invalid claim
  options. State and directory entries are synced before a claim succeeds.
  Post-record lock-release problems surface as non-retriable claim warnings.
  The skill's legacy `--max-rounds` flag remains an evidence-round limit;
  `--max-attempts` is the distinct overridable launch budget.
  Failed, killed, missing-report, and inconclusive launches remain spent, so
  agent bookkeeping cannot turn the cap into an unattended retry loop.
- **RCL-19: large chunked runs remain observable when redirected.** RCL now
  prints the reviewer × chunk call plan, concurrency, waves, per-call timeout,
  and timeout-bound queue estimate. Non-TTY runs emit bounded completion
  checkpoints and heartbeat lines with success/timeout/error/parse-failure
  counts instead of leaving a static spinner line for tens of minutes.
- Gemini responses containing literal JSON control characters inside string
  values get one narrowly scoped, semantics-preserving escape pass with an
  explicit warning. Controls outside strings and every other malformed shape
  remain `parse_failed`.

## 1.8.2

- **Cross-model agreement no longer disappears when reviewers describe the
  same defect in different words.** Dedup now recognizes independently
  corroborated findings in a tight file/line neighborhood before report
  thresholds run, so agreement raises the signal instead of splitting into
  single-reviewer findings that all sink below `minConsensusScore`.
- The agreement fallback is deliberately conservative: it requires distinct
  model/role evidence, dense local support, strict lexical confirmations, and
  bounded spans; established and opposing concepts remain separate. The
  behavior is pinned by nine real council runs, including two-sided over-merge
  guards. No report threshold was loosened.

## 1.8.1

- **A reviewer that returns no findings array is no longer reported as
  successful.** Follow-up to the 1.8.0 parse-failure work, which gated the
  new `parse_failed` status on the dropped-findings counter — and that
  counter only moves inside the salvage loop, which never runs when the
  response has no `findings` array at all. So a truncated, refused, or
  prose-only answer still came out as `success` with zero findings:
  arguably the more common total loss than "every individual finding was
  malformed", which was the case 1.8.0 did fix. The parser now returns an
  explicit `unusable` verdict and the status gates on that. The markdown
  degraded-coverage banner fires on either signal, so a lost reviewer with
  no malformed-finding count is still named.

## 1.8.0

- **String line numbers no longer discard findings.** Models routinely emit
  `"startLine": "59"`, and the strict `z.number()` rejected it. When every
  finding in a response was affected the whole reviewer was lost — in an
  observed run, an entire `test-coverage` role vanished, and it was the only
  reviewer across three rounds to catch a real test gap. Line numbers are
  coerced now, and severity/category tolerate stray casing and whitespace.
- **A reviewer whose output was wholly unparseable is no longer reported as
  successful.** It gets the new `parse_failed` status, so — like a refusal —
  it renders as failed, is excluded from `successfulReviews`, and drops out
  of consensus rather than counting as a reviewer that "found nothing".
- **Degraded coverage reaches the report.** `ModelReview` now carries
  `droppedFindings` and `warnings`, summed across chunks; the markdown report
  gets a banner above the reviewer table naming the lost reviewers, and the
  terminal, GitHub, and JSON surfaces show per-reviewer drop counts. The
  skills tell people to read reports from files rather than console
  scrollback, so warnings that only ever reached `console.warn` were
  invisible exactly when the documented workflow was followed correctly.

## 1.7.0

- **A model refusal is no longer reported as a clean review.** Providers
  decline in-band — Claude answers HTTP 200 with `stop_reason: "refusal"`,
  OpenRouter reports the same upstream refusal as
  `finish_reason: "content_filter"`, Gemini as a `SAFETY` finish reason —
  and rcl recorded all of them as a *successful review with zero findings*.
  That was worst exactly where it mattered most: refusals cluster on
  security-relevant diffs, the reviewer still counted toward
  `successfulReviews` (so the CI "nothing was reviewed" guard stayed quiet),
  and consensus treated it as a relevant reviewer that looked and found
  nothing — which *lowered* the confidence of real findings other models
  caught. All four adapters now classify refusals as `error` with the
  provider's category/explanation, so they render `✗` in the reviewer table
  and drop out of consensus. Backstop: any empty response body after a 200
  is an error too, since a reviewer that returned nothing reviewed nothing.

- **Key distribution via Harness.** In repos with a committed
  `.harness-cli/config.json`, provider keys missing from the environment are
  fetched from the Harness backend (`GET /api/v1/model-keys`, staff-gated)
  using the `harness login` credential, and injected for the run. Env always
  wins; the token is only sent to the host that minted it; every failure
  degrades silently to plain-env behavior (3s timeout, nothing written to
  disk or logs). Disable with `RCL_NO_HARNESS_KEYS`.

## 1.6.0

- **`rcl discuss` — one-shot council discussion of a finding.** Ask the
  models that flagged a finding a follow-up question, with context
  reconstructed from a saved report (`--report report.json --finding <id>
  "question"`, `<id>:<n>` disambiguates colliding model-generated ids,
  appendix findings addressable, `--context` attaches code). Answers run in
  parallel through the normal adapter timeout/retry machinery via a new
  free-text `ask()` on every provider adapter. No session state — each
  discuss is one independent round. Below-threshold and disputed findings
  (which carry per-model positions since this release) are the intended
  targets.
- Taxonomy phrases now match across arbitrary whitespace (line-wrapped
  "cross-site scripting" still fires) — surfaced by dogfooding `rcl
  discuss` against the taxonomy's own review findings.

- **Taxonomy-boosted dedup.** When two findings at the same location (strictly
  overlapping line ranges) both name the same issue concept — sql injection,
  IDOR, hardcoded secret, race condition, … — they now merge regardless of
  wording (concept similarity 0.8+, taken as `max()` with token similarity so
  it can only add merges, never remove them). Closes the calibration gap
  where genuine cross-model duplicates scored 0.29–0.55 on token overlap.
  Benchmarked on the fixture corpus: merge recall 0.70 → 1.00 at precision
  1.00; the boost is location-gated so two *different* same-concept findings
  in nearby lines stay separate (the ungated code-council variant merged
  them). Concept phrases match at word boundaries — no substring taxonomy.
- **Plan review: `rcl review-plan <file>`.** Council a plan document (PRD,
  design doc) before code exists, with optional `--focus feasibility |
  completeness | risks | timeline`. The plan is loaded as a synthetic
  single-file diff so chunking, dedup, consensus, and the agreement-tier
  report work unchanged; prompts are plan-adapted (roles get a plan
  preamble, the base prompt reinterprets categories for design documents,
  code-language checklists are skipped). Defaults to a plan-suited role
  subset (general, architecture, edge-case-hunter, + spec-compliance with
  `--spec`); explicit role flags and config `roles` override.

- **Report restructured by agreement tier.** Markdown reports (and the
  GitHub summary comment) now organize findings by how broadly the fleet
  agrees — unanimous / majority / minority (2+ models) / disputed /
  single-model — instead of one severity-ranked list, so the reader triages
  independently-confirmed findings first and spends judgment where the
  council disagrees. Disputed findings render per-model positions ("who
  rated what, and why"). JSON consumers: `consensus.tier` and
  `consensus.positions` (disputed only) are new additive fields; existing
  fields are unchanged.
- **Below-threshold findings are demoted, not deleted.** Findings that fail
  `minConsensusScore`/`minConfidence` now land in a collapsed
  "worth checking" appendix (capped at 20 entries in markdown; the JSON
  `belowThresholdFindings` field carries all of them) instead of vanishing —
  in one dogfood round 73 of 96 deduped findings were silently dropped,
  including a genuine single-model catch. They are never counted in
  severity totals or CI gating. Disable with
  `output.belowThresholdAppendix: false`. Programmatic consumers of
  `applyReportThresholds` note: its `dropped` return field changed from a
  count to the dropped `ConsensusFinding[]` (use `dropped.length` for the
  old value).

- **Review uncommitted work: `rcl review --staged` / `--working-tree`.**
  `--staged` reviews `git diff --cached`, `--working-tree` reviews
  `git diff HEAD` (staged + unstaged) — no more `git diff > file` dance.
  The flags replace the positional target and are mutually exclusive with
  it. Untracked files are not included (invisible to `git diff`).
  `--post` on a non-PR source now warns instead of silently doing nothing.

- **`reasoningEffort` is configurable** (`low` | `medium` | `high`, default
  `medium`) instead of hardcoded, threaded from config through the runner to
  the OpenRouter adapter.
- **Skill definitions are generated from one source.** `skills/src/*.md`
  plus `npm run build:skills` produce all six `SKILL.md` files; `npm test`
  fails if the committed files drift from the source.
- Fixed: `src/index.ts` fell back to inline `120_000` / `3` / `6` literals
  when config values were absent, so the timeout default no longer matched
  `DEFAULT_TIMEOUT_MS` (600s). It now falls back to the shared constants.

## 1.5.0

- **OpenRouter provider.** Models prefixed `openrouter/` route through the
  OpenAI-compatible adapter against `https://openrouter.ai/api/v1`,
  authenticated via `OPENROUTER_API_KEY`. The prefix keeps OpenRouter's
  vendor segment: `openrouter/moonshotai/kimi-k3` sends `moonshotai/kimi-k3`
  on the wire. A missing key fails that model's reviews loudly instead of
  silently falling back to `OPENAI_API_KEY`.
- **Default fleet reshuffle: seven models, seven labs, one seat each.**
  `DEFAULT_MODELS` (general role + specialist round-robin) is now
  claude-fable-5, gpt-5.6-sol, gemini-3.6-flash (bumped from 3.5-flash,
  verified served under that id by the native Gemini API), and
  `openrouter/moonshotai/kimi-k3`. `DEFAULT_SECONDARY_MODELS` (specialist
  round-robin only) replaces the previous-gen trio (claude-opus-4-8,
  gpt-5.4, gemini-2.5-pro) with `openrouter/qwen/qwen3.8-max`,
  `openrouter/deepseek/deepseek-v4-flash-0731`, and
  `openrouter/x-ai/grok-4.5`. Every default voter now comes from a
  distinct training lineage, so consensus agreement always reflects
  independent confirmation.
- **Defaults degrade gracefully without OPENROUTER_API_KEY.** Upgrading from
  1.4.x with only the big-three keys keeps working: openrouter/ entries are
  dropped from the *default* lists with a warning instead of erroring on
  every run. Explicitly configured openrouter models still fail loudly.
  Note the flip side: with the key set, default reviews also send code to
  OpenRouter (see README). Because the default *secondary* list is now
  entirely OpenRouter-hosted, running without the key leaves it empty and
  every specialist role is dispatched across the three remaining SOTA
  models — reviews still work, but with less reviewer diversity than
  1.4.x, which shipped three non-OpenRouter secondaries. The startup
  warning names the surviving fleet.
- **OpenRouter reviews run with bounded reasoning (`effort: medium`).**
  Unbounded, the fleet's reasoning models (kimi-k3, qwen3.8-max,
  deepseek-v4, grok-4.5) think for 5–10 minutes and/or exhaust the 16k
  completion budget before emitting findings — across three dogfood
  council rounds, 4 of 7 OpenRouter seats completed zero reviews.
  Bounding effort bounds both reasoning tokens and wall-clock.
- **Default per-call timeout raised 120s → 600s.** Reasoning-heavy models
  (kimi-k3, qwen3.8-max, deepseek-v4, grok-4.5) time out wholesale at 120s
  on real diffs, and mostly still at 300s (successful calls measured
  217–291s) — found by dogfooding this release on its own diff.

## 1.4.1

- Bump the default OpenAI SOTA model from `gpt-5.5` to `gpt-5.6-sol` in
  `DEFAULT_MODELS`. No other behavior changes; `gpt-5.6-sol` routes through
  `max_completion_tokens` automatically (gpt-5.x family).

## 1.4.0

A correctness and reliability pass fixing every finding from a full multi-track
code review (see `REVIEW_FIXES_PRD.md`). Test count grew from 79 to 190.

### Fixed — coverage

- **Multi-chunk review.** Large diffs were only reviewed up to the first chunk
  (~2000 lines / 20 files); the rest was silently dropped. Reviews now fan out
  across every chunk and merge back to one result per reviewer.
- **PR file listing is paginated** — PRs with more than 100 changed files are no
  longer truncated.
- **Oversized single-file patches are capped** with an explicit truncation
  marker instead of being sent to models unbounded.

### Fixed — reliability

- **CI fails when zero reviewers succeed** (previously exited 0 — green with
  nothing reviewed).
- **Timeout classification** now works: SDK abort errors were never detected, so
  timeouts were misreported as generic errors.
- **Google adapter** clears its timeout timer and passes an abort signal, so runs
  no longer hang up to 120s after finishing and timed-out requests are cancelled.
- **`openai-compat/` model prefix** is stripped before the API call (local models
  were 404ing on every request).
- **Truncated responses** (hit token limit) are reported as errors, not empty
  successes.
- SDK-internal retries disabled; the adapter owns retries with a predicate
  covering 429/500/502/503/504/529.
- Runner uses a worker pool (no head-of-line blocking) and always completes its
  progress counter.

### Fixed — security

- **No executable config discovery.** Config search is limited to declarative
  files (`.yml`/`.yaml`/`.json`) in the current directory only — running rcl in
  an untrusted checkout can no longer execute attacker JS with your API keys.
- **Invalid config is fatal** instead of silently falling back to cloud default
  models.
- **Prompt-injection delimiters** in untrusted diff/context content are
  neutralized so a PR can't fake the untrusted-region boundary.
- **Model output is sanitized** before posting to GitHub/markdown: `@mentions`
  and `#refs` neutralized, HTML stripped, `suggestedFix` safely fenced.
- **GitHub comment anchors are validated** against the diff; unmappable findings
  demote to the summary and a rejected review retries summary-only, so one bad
  line number can never drop the whole review.

### Fixed — consensus

- Specialist confirmation is gated on `isSpecialized`, so the all-category
  `general` role no longer inflates every finding's relevance/isolation score.
- A model that omits finding ids no longer loses its entire output; JSON
  extraction recovers from trailing prose and bare arrays.
- Line-overlap window is applied once (a window of 5 behaved as 10).
- One consensus vote per `(model, role)` reviewer; blocking findings are never
  filtered out by report thresholds.
- `minConfidence` / `minConsensusScore` now filter reported findings; role
  `severityBias` becomes calibration guidance in the prompt (all three were
  previously dead config).

### Fixed — roles

- Content-dependent roles (`project-rules`, `spec-compliance`) are skipped when
  their content is absent instead of burning a call and hallucinating.
- All-invalid `--reviewer` pairs error instead of running an empty review.
- Custom roles inherit `isSpecialized`/`description` from an overridden builtin
  (matched case-insensitively); role lookups are case-insensitive.

### Dependencies

- Removed unused `simple-git` (high-severity RCE advisory, zero imports).
- `npm audit fix` for `protobufjs` (critical) and `ws` (high). No high/critical
  advisories remain in the production tree.
