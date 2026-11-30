import type { RecoverySource } from './recovery-source.js';
import { createHash } from 'node:crypto';
import type { Config } from '../config/schema.js';
import type { ResolvedGatingConfig } from '../consensus/gating.js';
import type { StrictFallbackMarker } from '../consensus/strict-fallback.js';
import type { BinaryFiles, Diff, FileChange, LeftOutPaths } from '../resolver/types.js';
import type { ReviewAssignment } from '../roles/types.js';
import { detectProvider } from '../roles/dispatcher.js';
import type { ReviewerEvidenceDescriptor } from './reviewer-evidence.js';
import { uuidv7 } from './uuid.js';

/**
 * The self-describing report header (evidence ledger, epic IO-12475
 * section 5.1). Written INSIDE the report JSON as `ReviewResult.run`, so a
 * report on disk says which commit it reviewed, with which roster and
 * settings, without any network behavior. Field names are the wire contract
 * Harness ingests, hence snake_case here while the rest of the report keeps
 * its camelCase history.
 *
 * Every field is allow-listed by construction: the builder receives exactly
 * the values it records and never sees `process.env` or a config object it
 * would echo verbatim (the config becomes a digest; the GitHub token is
 * excluded from even that).
 */

export type TargetKind = 'pr' | 'patch' | 'staged' | 'working_tree' | 'plan';
export type RosterLane = 'blocking' | 'secondary' | 'async' | 'verification';
export type RunnerKind = 'agent' | 'ci' | 'human';
export type SpecSource = 'flag' | 'repo_file' | `harness_issue:${string}`;

export interface RosterEntry {
  model: string;
  role: string;
  provider: string;
  lane: RosterLane;
}

export interface RunTarget {
  kind: TargetKind;
  repo?: string;
  pr_number?: number;
  url?: string;
  head_sha?: string;
  base_sha?: string;
  head_ref?: string;
  base_ref?: string;
  /** SHA-256 over the canonical file/patch serialization (see diffDigest). */
  diff_sha256: string;
  /** Generated files whose patch the council did not read; each is still bound in `diff_sha256`. */
  left_out?: LeftOutPaths;
  /** Binary files the council read no patch for; each is still bound in `diff_sha256`. */
  binary_files?: { count: number; files: { path: string; blob_sha: string }[] };
  files: number;
  additions: number;
  deletions: number;
}

export interface RunnerClaim {
  kind: RunnerKind;
  agent?: string;
  ci_run_id?: string;
  host?: string;
}

export interface ConvergeContext {
  /** Versioned local predecessor commitment, present only on recovered-v3 production.
   * It cannot confer attestation; ordinary admission verifies it under target ownership. */
  recovery_source?: RecoverySource;
  target: string;
  round?: number;
  attempt?: number;
  cycleId?: string;
}

export interface RunHeader {
  /** Client UUIDv7 — the idempotency key for delivery retries. */
  id: string;
  rcl_version: string;
  command: 'review' | 'review-plan';
  target: RunTarget;
  roster: RosterEntry[];
  config_sha256: string;
  thresholds: {
    min_consensus_score: number;
    min_confidence: number;
    dedupe_line_window: number;
    jaccard_threshold: number;
  };
  gating: {
    mode: ResolvedGatingConfig['mode'];
    bound_classification_protocol?: 1;
    min_models: number;
    verification_model?: string;
    verification_reasoning_effort?: ResolvedGatingConfig['verificationReasoningEffort'];
    verification_timeout_ms: number;
    verification_pass_timeout_ms?: number;
    /** The larger bound a pass applied when its workload stretched the configured one (RCL-206). */
    verification_pass_effective_timeout_ms?: number;
    /** Present only when the whole verification pass failed (`consensus/strict-fallback.ts`). */
    strict_fallback?: StrictFallbackMarker;
  };
  spec?: { source: SpecSource; sha256: string };
  context_files: Array<{ path: string; sha256: string }>;
  /** review-plan only: the effective focus mode, which shapes the prompts. */
  plan?: { focus: string };
  /** Best-effort environment claim; the credential's user is the authority. */
  runner: RunnerClaim;
  started_at: string;
  finished_at: string;
  duration_ms: number;
  /** Computed even without --ci so the gate verdict is recorded uniformly. */
  ci_exit_code: number;
  converge?: Omit<ConvergeContext, 'cycleId'>;
  cycle_id?: string;
  /** `backfill` for recovered history (`rcl telemetry backfill`); absent means live. */
  provenance?: 'live' | 'backfill';
  /** Original immutable modern report, only on a non-gating historical import. */
  historical_source?: { original_run_id: string; report_sha256: string };
  /** Compact binding only; raw prompts and results stay in the private artifact. */
  reviewer_evidence?: ReviewerEvidenceDescriptor;
}

export interface ResolvedThresholds {
  minConsensusScore: number;
  minConfidence: number;
  dedupeLineWindow: number;
  jaccardThreshold: number;
}

export interface RunHeaderInput {
  cycleId?: string;
  id?: string;
  rclVersion: string;
  command: RunHeader['command'];
  target: {
    kind: TargetKind;
    repo?: string;
    prNumber?: number;
    url?: string;
    headSha?: string;
    baseSha?: string;
    headRef?: string;
    baseRef?: string;
    leftOut?: LeftOutPaths;
    binaryFiles?: BinaryFiles;
  };
  diff: Diff;
  roster: RosterEntry[];
  config: Config;
  thresholds: ResolvedThresholds;
  gating: ResolvedGatingConfig;
  /** The failed verification pass's declaration, when this round fell back to severity gating. */
  strictFallback?: StrictFallbackMarker;
  /** The whole-pass bound the verification pass applied, when larger than the configured one. */
  verificationPassEffectiveTimeoutMs?: number;
  spec?: { source: SpecSource; sha256: string };
  contextFiles?: Array<{ path: string; sha256: string }>;
  plan?: { focus: string };
  runner: RunnerClaim;
  startedAt: Date;
  finishedAt: Date;
  ciExitCode: number;
  converge?: ConvergeContext;
}

export function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex');
}

/**
 * JSON with object keys sorted at every level, so digests ignore key order.
 * Values JSON cannot express (undefined, functions, symbols) serialize as
 * `null` — the same as `JSON.stringify` does for them inside arrays — so the
 * result is always a string and never the bare `undefined` JSON.stringify
 * returns for a top-level non-value.
 */
export function stableStringify(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  if (typeof value === 'object' && value !== null) {
    const entries = Object.entries(value as Record<string, unknown>)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([k, v]) => `${JSON.stringify(k)}:${stableStringify(v)}`);
    return `{${entries.join(',')}}`;
  }
  const encoded: string | undefined = JSON.stringify(value);
  return encoded === undefined ? 'null' : encoded;
}

export function guardedInputSha256(value: Record<string, unknown>): string {
  // A guarded matrix repeats each chunk's prompt for every reviewer. Stream
  // the exact stableStringify spelling without retaining the expanded matrix.
  // Frames bound traversal memory by nesting/keys rather than serialized size;
  // ancestor tracking rejects cycles but permits shared prompt objects.
  type Frame =
    | { kind: 'array'; value: unknown[]; index: number; length: number }
    | { kind: 'object'; value: object; index: number; entries: [string, unknown][] };
  const hash = createHash('sha256');
  const frames: Frame[] = [];
  const ancestors = new WeakSet<object>();
  function enter(item: unknown): void {
    if (typeof item !== 'object' || item === null) {
      hash.update(JSON.stringify(item) ?? 'null');
      return;
    }
    if (ancestors.has(item)) throw new TypeError('Circular guarded review input');
    ancestors.add(item);
    if (Array.isArray(item)) {
      hash.update('[');
      frames.push({ kind: 'array', value: item, index: 0, length: item.length });
    } else {
      const entries = Object.entries(item)
        .filter(([, child]) => child !== undefined)
        .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
      hash.update('{');
      frames.push({ kind: 'object', value: item, index: 0, entries });
    }
  }
  enter(value);
  while (frames.length > 0) {
    const frame = frames[frames.length - 1]!;
    const length = frame.kind === 'array' ? frame.length : frame.entries.length;
    if (frame.index === length) {
      hash.update(frame.kind === 'array' ? ']' : '}');
      ancestors.delete(frame.value);
      frames.pop();
      continue;
    }
    const index = frame.index++;
    if (index > 0) hash.update(',');
    if (frame.kind === 'array') {
      // Preserve stableStringify's map/join spelling for sparse array holes.
      if (index in frame.value) enter(frame.value[index]);
    } else {
      const [key, child] = frame.entries[index]!;
      hash.update(JSON.stringify(key));
      hash.update(':');
      enter(child);
    }
  }
  return hash.digest('hex');
}

/**
 * Digest of what the council actually read: every file's name, status,
 * previous name and patch, sorted by filename so the value is independent of
 * listing order. The serialization is JSON — every field delimited and
 * escaped — so two distinct diffs cannot collide by sharing a separator
 * character in a filename or patch line. Uniform across PR, patch, git and
 * plan modes (PR mode has no raw diff).
 */
export function diffDigest(files: readonly FileChange[]): string {
  // Streamed file by file — the bytes hashed are exactly
  // stableStringify(array of records), but only one record's patch is ever
  // serialized at a time, so a very large diff never needs a second full
  // copy of itself in memory.
  const hash = createHash('sha256');
  const sorted = [...files].sort((a, b) =>
    a.filename < b.filename ? -1 : a.filename > b.filename ? 1 : 0
  );
  hash.update('[');
  sorted.forEach((f, i) => {
    if (i > 0) hash.update(',');
    // additions/deletions are part of the record: for a binary or oversized
    // file GitHub sends no patch, and the counts are then the only thing
    // that distinguishes two different changes to it.
    hash.update(
      stableStringify({
        filename: f.filename,
        status: f.status,
        previousFilename: f.previousFilename ?? null,
        patch: f.patch,
        additions: f.additions,
        deletions: f.deletions,
        // Binds a patchless (binary / oversized) file to its content where
        // the source provides a blob id.
        blobSha: f.blobSha ?? null,
      })
    );
  });
  hash.update(']');
  return hash.digest('hex');
}

/** Config fields that are credentials: never part of any digest. */
export const EXCLUDED_CONFIG_FIELDS = ['githubToken', 'harness'] as const satisfies ReadonlyArray<keyof Config>;

/**
 * The config fields the digest covers — an explicit allow-list. Every key of
 * `ConfigSchema` must appear either here or in `EXCLUDED_CONFIG_FIELDS`: the
 * exhaustiveness assertion below turns a new field into a compile error until
 * someone decides which list it belongs to, so a new setting can neither be
 * silently dropped from the digest nor a new credential silently hashed.
 */
export const DIGESTED_CONFIG_FIELDS = [
  'models',
  'secondaryModels',
  'asyncModels',
  'roles',
  'reviewers',
  'customRoles',
  'couplingLens',
  'thresholds',
  'gating',
  'output',
  'timeout',
  'asyncTimeout',
  'quorumFraction',
  'maxRetries',
  'concurrency',
  'providerConcurrency',
  'reasoningEffort',
  'openaiReasoningEffort',
  'context',
  'spec',
  'focus',
] as const satisfies ReadonlyArray<Exclude<keyof Config, (typeof EXCLUDED_CONFIG_FIELDS)[number]>>;

// Compile-time exhaustiveness: a Config key in neither list fails the build.
type UndecidedConfigField = Exclude<
  keyof Config,
  (typeof DIGESTED_CONFIG_FIELDS)[number] | (typeof EXCLUDED_CONFIG_FIELDS)[number]
>;
const _everyConfigFieldDecided: [UndecidedConfigField] extends [never] ? true : never = true;
void _everyConfigFieldDecided;

/** Canonical allow-listed, resolved config fields (never a credential). */
export function configIdentity(config: Config): string {
  const projection: Record<string, unknown> = {};
  for (const key of DIGESTED_CONFIG_FIELDS) {
    if (config[key] !== undefined) projection[key] = config[key];
  }
  return stableStringify(projection);
}

/** Digest shared by report headers, launch identity and original-policy proof. */
export function configDigest(config: Config): string {
  return sha256Hex(configIdentity(config));
}

/** A dispatched seat's lane: the council's own models block, the others are secondary. */
export function assignmentLane(model: string, coreModels: readonly string[], explicit = false): 'blocking' | 'secondary' {
  return explicit || coreModels.includes(model) ? 'blocking' : 'secondary';
}

export function buildRoster(input: {
  assignments: readonly ReviewAssignment[];
  asyncAssignments: readonly ReviewAssignment[];
  /** The blocking council's own models (`config.models`); others are secondary. */
  coreModels: readonly string[];
  /** Explicit --reviewer pairs are exact manual control: all blocking. */
  explicit?: boolean;
  gating: ResolvedGatingConfig;
}): RosterEntry[] {
  const roster: RosterEntry[] = input.assignments.map((a) => ({
    model: a.model,
    role: a.role.name,
    provider: a.provider,
    lane: assignmentLane(a.model, input.coreModels, input.explicit),
  }));
  for (const a of input.asyncAssignments) {
    roster.push({ model: a.model, role: a.role.name, provider: a.provider, lane: 'async' });
  }
  if (input.gating.mode === 'verified-consensus' && input.gating.verificationModel) {
    roster.push({
      model: input.gating.verificationModel,
      role: 'verification',
      provider: detectProvider(input.gating.verificationModel),
      lane: 'verification',
    });
  }
  return roster;
}

const MAX_HOST_CHARS = 64;

/** Environment markers → agent name. Only these variables are ever read. */
const AGENT_MARKERS: ReadonlyArray<[envVar: string, agent: string]> = [
  ['CLAUDECODE', 'claude-code'],
  ['CLAUDE_CODE_ENTRYPOINT', 'claude-code'],
  ['CODEX_SANDBOX', 'codex'],
  ['CODEX_CI', 'codex'],
  ['CURSOR_AGENT', 'cursor'],
  ['GEMINI_CLI', 'gemini-cli'],
  ['AIDER_MODEL', 'aider'],
];

/**
 * Who appears to be driving this run. Recorded as a CLAIM: the server's
 * authoritative actor is the credential's user (and, for attested runs, the
 * OIDC claims). Pure: reads only the allow-listed variables of the `env`
 * it is handed.
 */
/**
 * CI markers → the variable carrying that provider's run id (when it has
 * one). Provider-specific markers come first; the generic `CI` flag most
 * providers also set is the last resort and carries no run id.
 */
const CI_MARKERS: ReadonlyArray<[envVar: string, runIdVar: string | undefined]> = [
  ['GITHUB_ACTIONS', 'GITHUB_RUN_ID'],
  ['GITLAB_CI', 'CI_PIPELINE_ID'],
  ['CIRCLECI', 'CIRCLE_WORKFLOW_ID'],
  ['BUILDKITE', 'BUILDKITE_BUILD_ID'],
  ['JENKINS_URL', 'BUILD_ID'],
  ['CI', undefined],
];

export function detectRunner(
  env: Readonly<Record<string, string | undefined>>,
  hostname: string
): RunnerClaim {
  const host = hostname.slice(0, MAX_HOST_CHARS);
  const isSet = (name: string): boolean => (env[name] ?? '').trim() !== '';
  for (const [envVar, runIdVar] of CI_MARKERS) {
    if (!isSet(envVar)) continue;
    const runId = runIdVar !== undefined ? env[runIdVar]?.trim() : undefined;
    return { kind: 'ci', ...(runId ? { ci_run_id: runId } : {}), host };
  }
  for (const [envVar, agent] of AGENT_MARKERS) {
    if (isSet(envVar)) return { kind: 'agent', agent, host };
  }
  return { kind: 'human', host };
}

const HARNESS_ISSUE_SOURCE = /^harness_issue:[A-Z][A-Z0-9]*-\d+$/;

export function parseSpecSource(value: string): SpecSource {
  if (value === 'flag' || value === 'repo_file') return value;
  if (HARNESS_ISSUE_SOURCE.test(value)) return value as SpecSource;
  throw new Error(
    `Invalid --spec-source "${value}". Use flag, repo_file, or harness_issue:<ID> (e.g. harness_issue:IO-1234).`
  );
}

/** A full Git object id: SHA-1 (40 hex) or SHA-256 repositories (64 hex). */
export const FULL_OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

/** Exact-head binding needs the full object id; abbreviations are ambiguous. */
export function validateSha(value: string, flag: string): string {
  const sha = value.trim().toLowerCase();
  if (!FULL_OBJECT_ID.test(sha)) {
    throw new Error(
      `${flag} must be a full 40- or 64-character hex commit SHA, got "${value}".`
    );
  }
  // Git's null object id means "no object" — a review cannot be bound to it.
  if (/^0+$/.test(sha)) {
    throw new Error(`${flag} is the null object id (all zeros), which names no commit.`);
  }
  return sha;
}

function positiveInt(value: string | undefined, flag: string): number | undefined {
  if (value === undefined || value === '') return undefined;
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) {
    throw new Error(`${flag} must be a positive integer, got "${value}".`);
  }
  return n;
}

/**
 * The converge loop's context for this round. Flags win over the
 * `RCL_CONVERGE_*` environment the rcl-converge skill exports; without a
 * target there is no converge context at all.
 */
export function resolveConvergeContext(
  flags: { convergeTarget?: string; round?: string; attempt?: string },
  env: Readonly<Record<string, string | undefined>>
): ConvergeContext | undefined {
  // A blank flag is "unset", so the environment still applies — a shell
  // expanding an empty variable into --round "" must not erase the round.
  const flag = (value: string | undefined): string | undefined =>
    value === undefined || value.trim() === '' ? undefined : value.trim();
  const target = (flag(flags.convergeTarget) ?? env['RCL_CONVERGE_TARGET'] ?? '').trim();
  // Validate before deciding whether a context exists at all: a bad --round
  // must fail fast even when the target is missing, and a round or attempt
  // without a target is a mistake, not something to drop silently.
  const round = positiveInt(flag(flags.round) ?? env['RCL_CONVERGE_ROUND'], '--round');
  const attempt = positiveInt(flag(flags.attempt) ?? env['RCL_CONVERGE_ATTEMPT'], '--attempt');
  if (target === '') {
    if (round !== undefined || attempt !== undefined) {
      throw new Error(
        '--round / --attempt (or RCL_CONVERGE_ROUND / RCL_CONVERGE_ATTEMPT) need a converge target: pass --converge-target <key> or RCL_CONVERGE_TARGET.'
      );
    }
    return undefined;
  }
  return {
    target,
    ...(round !== undefined ? { round } : {}),
    ...(attempt !== undefined ? { attempt } : {}),
  };
}

/** One human-readable phrase for status lines and the Markdown header. */
export function describeRunTarget(target: RunTarget): string {
  const where =
    target.kind === 'pr'
      ? `${target.repo ?? '?'}#${target.pr_number ?? '?'}`
      : target.kind === 'working_tree'
        ? 'working tree'
        : target.kind;
  const head = target.head_sha ? ` @ ${target.head_sha.slice(0, 12)}` : '';
  return `${where}${head} (diff ${target.diff_sha256.slice(0, 12)})`;
}

export function buildRunHeader(input: RunHeaderInput): RunHeader {
  const { target, diff } = input;
  if (input.cycleId !== undefined && input.converge?.cycleId !== undefined && input.cycleId !== input.converge.cycleId) {
    throw new Error('review_cycle_header_mismatch');
  }
  return {
    id: input.id ?? uuidv7(),
    rcl_version: input.rclVersion,
    command: input.command,
    target: {
      kind: target.kind,
      ...(target.repo !== undefined ? { repo: target.repo } : {}),
      ...(target.prNumber !== undefined ? { pr_number: target.prNumber } : {}),
      ...(target.url !== undefined ? { url: target.url } : {}),
      ...(target.headSha !== undefined ? { head_sha: target.headSha } : {}),
      ...(target.baseSha !== undefined ? { base_sha: target.baseSha } : {}),
      ...(target.headRef !== undefined ? { head_ref: target.headRef } : {}),
      ...(target.baseRef !== undefined ? { base_ref: target.baseRef } : {}),
      diff_sha256: diffDigest(diff.files),
      ...(target.leftOut !== undefined ? { left_out: target.leftOut } : {}),
      ...(target.binaryFiles !== undefined ? { binary_files: { count: target.binaryFiles.count,
        files: target.binaryFiles.files.map(file => ({ path: file.path, blob_sha: file.blobSha })) } } : {}),
      files: diff.files.length,
      additions: diff.files.reduce((sum, f) => sum + f.additions, 0),
      deletions: diff.files.reduce((sum, f) => sum + f.deletions, 0),
    },
    roster: input.roster.map((r) => ({ ...r })),
    config_sha256: configDigest(input.config),
    thresholds: {
      min_consensus_score: input.thresholds.minConsensusScore,
      min_confidence: input.thresholds.minConfidence,
      dedupe_line_window: input.thresholds.dedupeLineWindow,
      jaccard_threshold: input.thresholds.jaccardThreshold,
    },
    gating: {
      mode: input.gating.mode,
      min_models: input.gating.minModels,
      ...(input.gating.verificationModel !== undefined
        ? { verification_model: input.gating.verificationModel }
        : {}),
      ...(input.gating.verificationReasoningEffort ? { verification_reasoning_effort: input.gating.verificationReasoningEffort } : {}),
      verification_timeout_ms: input.gating.verificationTimeoutMs,
      verification_pass_timeout_ms: input.gating.verificationPassTimeoutMs,
      ...(input.verificationPassEffectiveTimeoutMs !== undefined
        ? { verification_pass_effective_timeout_ms: input.verificationPassEffectiveTimeoutMs } : {}),
      ...(input.converge?.recovery_source ? { bound_classification_protocol: 1 as const } : {}),
      ...(input.strictFallback ? { strict_fallback: { version: input.strictFallback.version, cause: input.strictFallback.cause } } : {}),
    },
    ...(input.spec ? { spec: { source: input.spec.source, sha256: input.spec.sha256 } } : {}),
    context_files: (input.contextFiles ?? []).map((c) => ({ path: c.path, sha256: c.sha256 })),
    ...(input.plan ? { plan: { focus: input.plan.focus } } : {}),
    runner: { ...input.runner },
    started_at: input.startedAt.toISOString(),
    finished_at: input.finishedAt.toISOString(),
    duration_ms: Math.max(0, input.finishedAt.getTime() - input.startedAt.getTime()),
    ci_exit_code: input.ciExitCode,
    ...((input.cycleId ?? input.converge?.cycleId) ? { cycle_id: input.cycleId ?? input.converge?.cycleId } : {}),
    ...(input.converge ? { converge: {
      target: input.converge.target,
      ...(input.converge.round !== undefined ? { round: input.converge.round } : {}),
      ...(input.converge.attempt !== undefined ? { attempt: input.converge.attempt } : {}),
      ...(input.converge.recovery_source ? { recovery_source: { ...input.converge.recovery_source } } : {}),
    } } : {}),
  };
}
