import { execFile, spawn } from 'child_process';
import { promisify } from 'util';
import { mkdtemp, readdir, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseDiffFromString } from './local.js';
import { parseUnifiedDiff } from '../prepare/unified-diff.js';
import { binaryChangeLines } from './git-paths.js';
import { detectLanguage } from '../prepare/language.js';
import type { Diff, FileChange } from './types.js';

const execFileAsync = promisify(execFile);

// Preserve the ordinary local-reader limit. Explicit PR capacity has a
// separate finite ceiling and never truncates output to satisfy it.
const MAX_DIFF_BYTES = 10 * 1024 * 1024;
const MAX_PINNED_DIFF_BYTES = 32 * 1024 * 1024;

export type GitDiffMode = 'staged' | 'working-tree';

const MODE_ARGS: Record<GitDiffMode, string[]> = {
  // Staged changes only (what `git commit` would pick up right now).
  staged: ['diff', '--cached'],
  // Everything uncommitted relative to HEAD: staged + unstaged. Untracked
  // files are invisible to `git diff` and therefore not reviewed.
  'working-tree': ['diff', 'HEAD'],
};

async function runGit(args: string[], cwd: string, maxBytes = MAX_DIFF_BYTES): Promise<string> {
  try {
    const { stdout } = await execFileAsync(
      'git',
      // quotepath off so non-ASCII filenames survive parseDiffText's header
      // match; ext-diff off so a configured external diff tool can't replace
      // the unified format the parser expects.
      ['-c', 'core.quotepath=false', ...args, '--no-color', '--no-ext-diff'],
      { cwd, maxBuffer: maxBytes }
    );
    return stdout;
  } catch (err) {
    const stderr = (err as { stderr?: string }).stderr?.trim();
    throw new Error(`git ${args.join(' ')} failed${stderr ? `: ${stderr}` : `: ${String(err)}`}`);
  }
}

export interface GitHeads {
  /** `git rev-parse HEAD` — the commit a staged/working-tree review is relative to. */
  headSha?: string;
  /** Merge-base of HEAD with the remote default branch (`origin/HEAD`, then `origin/main`). */
  baseSha?: string;
}

/** A full object id in either repository format: SHA-1 (40 hex) or SHA-256 (64 hex). */
const FULL_OBJECT_ID = /^(?:[0-9a-f]{40}|[0-9a-f]{64})$/;

async function revParse(cwd: string, ...args: string[]): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git', args, { cwd });
    const sha = stdout.trim();
    return FULL_OBJECT_ID.test(sha) ? sha : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The remote default branch: `origin/HEAD` when the clone recorded it, else
 * the conventional names in order. Shallow CI checkouts and `git remote add`
 * clones have no `origin/HEAD`, so the fallbacks carry real weight.
 */
const DEFAULT_BRANCH_FALLBACKS = ['origin/main', 'origin/master'] as const;

/** Resolve the actual common ancestor when both explicitly named commits are available locally. */
export async function resolveGitMergeBase(baseSha: string, headSha: string, cwd = process.cwd()): Promise<string | undefined> {
  if (!FULL_OBJECT_ID.test(baseSha) || !FULL_OBJECT_ID.test(headSha)) return undefined;
  return revParse(cwd, 'merge-base', baseSha, headSha);
}

/**
 * Best-effort exact-head binding for local review modes (IO-12475 section
 * 8.1). Never throws: outside a repository, on an unborn branch, or without
 * a remote default branch the corresponding field is simply absent and the
 * report records only the diff digest.
 */
export async function resolveGitHeads(cwd = process.cwd()): Promise<GitHeads> {
  const headSha = await revParse(cwd, 'rev-parse', 'HEAD');
  if (headSha === undefined) return {};
  let baseSha: string | undefined;
  for (const ref of ['origin/HEAD', ...DEFAULT_BRANCH_FALLBACKS]) {
    baseSha = await revParse(cwd, 'merge-base', 'HEAD', ref);
    if (baseSha !== undefined) break;
  }
  return { headSha, ...(baseSha !== undefined ? { baseSha } : {}) };
}

export async function loadGitDiff(mode: GitDiffMode, cwd = process.cwd(), maxDiffBytes?: number): Promise<Diff> {
  const maxBytes = validateDiffCapacity(maxDiffBytes);
  // Fail with a clear message when we're not in a git repository (or git is
  // missing) before attempting the actual diff.
  try {
    await execFileAsync('git', ['rev-parse', '--git-dir'], { cwd });
  } catch {
    throw new Error(`--${mode} requires running inside a git repository`);
  }

  const diffText = await runGit(MODE_ARGS[mode], cwd, maxBytes);
  return { ...parseDiffFromString(diffText), source: 'local' };
}

export interface PinnedGitDiffOptions {
  owner: string;
  repo: string;
  baseSha: string;
  headSha: string;
  cwd?: string;
  maxBytes?: number;
  /** GitHub's immutable base...head comparison, when acquired by the caller. */
  expectedMergeBaseSha?: string;
}

/** Only unavailable local objects permit a hosted acquisition retry. */
export class PinnedGitObjectsUnavailableError extends Error {}

/** Hosted acquisition hit its storage or time bound; the message names the bound. */
export class HostedFetchBoundError extends Error {}

/** A pinned patch whose bytes cannot be decoded without replacement is not a lossless review input. */
class PinnedPatchEncodingError extends Error {}

function decodeGitText(bytes: Uint8Array): string {
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); }
  catch { throw new PinnedPatchEncodingError('A complete PR patch contains bytes that are not valid UTF-8 and cannot be reviewed losslessly.'); }
}

/**
 * A timeout, output limit or missing git binary is an operational failure, not
 * proof that objects or the origin are absent, and must not select hosted
 * acquisition. A Git exit status (numeric code) is a real answer and does not.
 */
function rethrowOperationalGitFailure(error: unknown): void {
  if (error instanceof PinnedPatchEncodingError) throw error;
  const failure = error as { killed?: unknown; signal?: unknown; code?: unknown };
  if (failure.killed === true || typeof failure.signal === 'string' || typeof failure.code === 'string') throw error;
}

function validateDiffCapacity(requested?: number): number {
  const maxBytes = requested ?? MAX_DIFF_BYTES;
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || maxBytes > MAX_PINNED_DIFF_BYTES) {
    throw new Error(`Invalid Git diff capacity: expected 1–${MAX_PINNED_DIFF_BYTES} bytes.`);
  }
  return maxBytes;
}

function githubRepository(remote: string): string | undefined {
  const ssh = /^git@github\.com:([^\s]+)$/i.exec(remote);
  let path: string;
  if (ssh) path = ssh[1]!;
  else {
    let url: URL;
    try { url = new URL(remote); } catch { return undefined; }
    if (!['https:', 'ssh:'].includes(url.protocol) || url.hostname.toLowerCase() !== 'github.com' ||
      url.port || url.search || url.hash) return undefined;
    path = url.pathname.replace(/^\//, '');
  }
  path = path.replace(/\/$/, '');
  return /^[\w.-]+\/[\w.-]+(?:\.git)?$/u.test(path)
    ? path.replace(/\.git$/i, '').toLowerCase() : undefined;
}

/** Read the exact PR comparison from existing objects; never fetch or change refs. */
export async function loadPinnedGitDiff(options: PinnedGitDiffOptions): Promise<Diff & { mergeBaseSha: string }> {
  const cwd = options.cwd ?? process.cwd();
  const maxBytes = validateDiffCapacity(options.maxBytes);
  if (!FULL_OBJECT_ID.test(options.baseSha) || !FULL_OBJECT_ID.test(options.headSha) ||
    (options.expectedMergeBaseSha !== undefined && !FULL_OBJECT_ID.test(options.expectedMergeBaseSha))) {
    throw new Error('Pinned PR diff requires exact commits, not revision names.');
  }
  // Object reads in partial clones can otherwise invoke a promisor fetch.
  // Deny transports as a backstop for Git versions predating NO_LAZY_FETCH;
  // the separately bounded hosted reader is the only acquisition path.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  Object.assign(env, { GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '',
    GIT_TERMINAL_PROMPT: '0', GIT_OPTIONAL_LOCKS: '0', LC_ALL: 'C', GIT_CONFIG_NOSYSTEM: '1', GIT_ATTR_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null' });
  const readGit = async (args: string[], bound = 16_384): Promise<string> => {
    try {
      const { stdout } = await execFileAsync('git', ['--no-replace-objects', ...args], {
        cwd, env, maxBuffer: bound, encoding: 'buffer', timeout: 60_000,
      });
      return decodeGitText(stdout);
    } catch (error) {
      const failure = error as { code?: unknown; stderr?: unknown };
      const stderr = Buffer.isBuffer(failure.stderr) ? failure.stderr.toString('utf8') : failure.stderr;
      const missing = typeof stderr === 'string'
        ? /^fatal: unable to read ([a-f0-9]+)\r?$/m.exec(stderr) : null;
      // Only an explicit missing object may select hosted acquisition. Output
      // limits and malformed patches must keep their original refusal.
      if (failure.code === 128 && missing && FULL_OBJECT_ID.test(missing[1]!)) {
        throw new PinnedGitObjectsUnavailableError('Pinned PR diff requires locally available objects; a referenced object is missing.');
      }
      throw error;
    }
  };
  let remote: string;
  try { remote = (await readGit(['config', '--get', 'remote.origin.url'])).trim(); }
  catch (error) {
    rethrowOperationalGitFailure(error);
    throw new PinnedGitObjectsUnavailableError('Pinned PR repository mismatch: a matching local GitHub origin is required.');
  }
  if (githubRepository(remote) !== `${options.owner}/${options.repo}`.toLowerCase()) {
    throw new PinnedGitObjectsUnavailableError('Pinned PR repository mismatch: the local origin does not identify the requested GitHub repository.');
  }
  let mergeBaseSha: string;
  try {
    if ((await readGit(['rev-parse', '--is-shallow-repository'])).trim() !== 'false') {
      throw new Error('incomplete ancestry');
    }
    for (const sha of [options.baseSha, options.headSha]) {
      if ((await readGit(['rev-parse', '--verify', `${sha}^{commit}`])).trim() !== sha) throw new Error('missing commit');
    }
    mergeBaseSha = (await readGit(['merge-base', '--all', options.baseSha, options.headSha])).trim();
    if (!FULL_OBJECT_ID.test(mergeBaseSha)) throw new Error('ambiguous or missing merge base');
  } catch (error) {
    rethrowOperationalGitFailure(error);
    throw new PinnedGitObjectsUnavailableError('Pinned PR diff requires both exact commits and one unambiguous merge base in a complete local repository.');
  }
  if (options.expectedMergeBaseSha !== undefined && options.expectedMergeBaseSha !== mergeBaseSha) {
    throw new Error('Pinned PR merge base disagrees with the exact GitHub comparison.');
  }
  const isUtf8Blob = (sha: string) => blobIsUtf8(['--no-replace-objects', 'cat-file', 'blob', sha], cwd, env, 60_000);
  return readPinnedPatch(readGit, isUtf8Blob, mergeBaseSha, options.headSha, maxBytes);
}

const EMPTY_TREE: Record<string, string> = {
  sha1: '4b825dc642cb6eb9a060e54bf8d69288fbee4904',
  sha256: '6ef19b41225c5369f1c104d45d8d85efa9b057b53b14b4b9b939dd74decc5321',
};

const NULL_DEVICE = process.platform === 'win32' ? 'NUL' : '/dev/null';
// Windows command lines are the tightest limit; stay well below it.
const ATTRIBUTE_CHECK_BATCH = 50;

/**
 * Git still reads `$GIT_DIR/info/attributes`, which no option disables. A
 * `-diff` or `binary` rule there prints a text change as binary, so a binary
 * path that carries a `diff` attribute fails closed instead of leaving review.
 */
async function refuseAttributeClassifiedBinaries(
  readGit: (args: string[], bound?: number) => Promise<string>,
  emptyTree: string,
  diff: Diff
): Promise<void> {
  const paths = [...new Set(diff.files.filter(file => file.binary).flatMap(file =>
    file.previousFilename === undefined ? [file.filename] : [file.filename, file.previousFilename]))];
  for (let start = 0; start < paths.length; start += ATTRIBUTE_CHECK_BATCH) {
    const batch = paths.slice(start, start + ATTRIBUTE_CHECK_BATCH);
    const fields = (await readGit([`--attr-source=${emptyTree}`, '-c', `core.attributesFile=${NULL_DEVICE}`, 'check-attr', '-z', 'diff', '--', ...batch], 1024 * 1024)).split('\0');
    // Each record is path, attribute, value; the output ends with a NUL.
    for (let index = 2; index < fields.length; index += 3) {
      if (fields[index] !== 'unspecified') {
        throw new Error('A pinned PR file has a Git binary classification set by a diff attribute outside the repository tree, so its content cannot be shown to be binary; remove the rule from .git/info/attributes.');
      }
    }
  }
}

/**
 * Git calls any content with a NUL byte binary, including a source file that
 * an interpreter still runs. A binary change leaves review only when the blob
 * the PR leaves behind (the old one for a deletion) is not valid UTF-8 text.
 */
async function refuseTextClassifiedBinaries(isUtf8Blob: (sha: string) => Promise<boolean>, diff: Diff): Promise<void> {
  for (const file of diff.files.filter(candidate => candidate.binary)) {
    if (await isUtf8Blob(file.blobSha!)) {
      throw new Error(`Pinned PR file ${file.filename} is valid UTF-8 text that Git prints as binary, for example because it holds a NUL byte, so its change cannot be reviewed.`);
    }
  }
}

/**
 * Stream a blob through a strict UTF-8 decoder and stop at the first invalid
 * byte, so a real binary costs a few bytes and only text is read in full.
 */
function blobIsUtf8(
  args: string[], cwd: string, env: NodeJS.ProcessEnv, timeoutMs: number,
  timeoutError = () => new Error('Pinned PR blob could not be read within its time bound.')
): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, env, stdio: ['ignore', 'pipe', 'ignore'] });
    const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
    let invalid = false, timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, Math.max(timeoutMs, 0));
    child.stdout.on('data', (chunk: Buffer) => {
      if (invalid) return;
      try { decoder.decode(chunk, { stream: true }); }
      catch { invalid = true; child.kill('SIGKILL'); }
    });
    child.once('error', () => { clearTimeout(timer); reject(new Error('Pinned PR blob could not be read.')); });
    child.once('close', (code) => {
      clearTimeout(timer);
      if (invalid) return resolve(false);
      if (timedOut) return reject(timeoutError());
      if (code !== 0) return reject(new Error('Pinned PR blob could not be read.'));
      try { decoder.decode(); resolve(true); } catch { resolve(false); }
    });
  });
}

async function readPinnedPatch(
  readGit: (args: string[], bound?: number) => Promise<string>,
  isUtf8Blob: (sha: string) => Promise<boolean>,
  mergeBaseSha: string,
  headSha: string,
  maxBytes: number
): Promise<Diff & { mergeBaseSha: string }> {
  let rawDiff: string, emptyTree: string | undefined;
  try {
    // A .gitattributes `binary` or `-diff` would print a text change as binary
    // and so hide it from review. Reading attributes from the empty tree
    // leaves only the content to decide what is binary.
    emptyTree = EMPTY_TREE[(await readGit(['rev-parse', '--show-object-format'])).trim()];
    if (emptyTree === undefined) throw new Error('unknown object format');
    // diff.relative and diff.ignoreSubmodules would silently drop files from a
    // "complete" patch, so the reader's own configuration must not decide.
    // quotepath on makes Git C-quote every non-ASCII byte, so an unquoted path
    // is ASCII and a raw U+FFFD can only be lossy decoding, never a filename.
    // Without --binary a binary change is one `Binary files … differ` line,
    // so binary content neither enters review nor spends the byte bound.
    // The global attributes file and Git's size threshold would otherwise
    // reclassify text too; both are pinned to a reader-independent value.
    rawDiff = await readGit([`--attr-source=${emptyTree}`, '-c', `core.attributesFile=${NULL_DEVICE}`,
      '-c', 'core.bigFileThreshold=512m', '-c', 'core.quotepath=true', '-c', 'diff.algorithm=myers',
      '-c', 'diff.indentHeuristic=true', '-c', 'diff.relative=false', 'diff', '--ignore-submodules=none', '--no-color', '--no-ext-diff', '--no-textconv',
      '--find-renames=50%', '--full-index', '--src-prefix=a/', '--dst-prefix=b/', '--unified=3',
      mergeBaseSha, headSha, '--'], maxBytes);
  } catch (error) {
    if (error instanceof PinnedGitObjectsUnavailableError || error instanceof PinnedPatchEncodingError ||
      error instanceof HostedFetchBoundError) throw error;
    throw new Error(`Pinned PR diff could not be read within its ${maxBytes}-byte output bound.`);
  }
  const { diff, metadataChecks } = parsePinnedBlocks(rawDiff);
  await refuseAttributeClassifiedBinaries(readGit, emptyTree!, diff);
  await refuseTextClassifiedBinaries(isUtf8Blob, diff);
  await refuseRunnableMetadataChanges(readGit, emptyTree!, headSha, metadataChecks);
  return { ...diff, mergeBaseSha };
}

/** A content-free change that gives its blob a source name or the executable bit. */
export interface MetadataCheck { file: FileChange; refusal: string }

/**
 * A pure rename or mode change carries no content diff, so Git never says
 * whether its blob is binary. Diffing each affected head blob against the
 * empty tree reads only those blobs, under the same pinned attributes and
 * size threshold as the patch, and Git prints a binary as `-\t-`.
 */
export async function refuseRunnableMetadataChanges(
  readGit: (args: string[], bound?: number) => Promise<string>,
  emptyTree: string,
  headSha: string,
  checks: MetadataCheck[]
): Promise<void> {
  for (let start = 0; start < checks.length; start += ATTRIBUTE_CHECK_BATCH) {
    const batch = checks.slice(start, start + ATTRIBUTE_CHECK_BATCH);
    const records = (await readGit([`--attr-source=${emptyTree}`, '--literal-pathspecs', '-c', `core.attributesFile=${NULL_DEVICE}`,
      '-c', 'core.bigFileThreshold=512m', 'diff', '--no-ext-diff', '--no-textconv', '--numstat', '-z',
      emptyTree, headSha, '--', ...batch.map(check => check.file.filename)], 1024 * 1024)).split('\0').filter(Boolean);
    const binaryByPath = new Map(records.map(record => {
      const [added, deleted, ...path] = record.split('\t');
      return [path.join('\t'), added === '-' && deleted === '-'] as const;
    }));
    for (const check of batch) {
      // A path Git did not answer for is unclassified, and unclassified is not text.
      const binary = binaryByPath.get(check.file.filename);
      if (binary === undefined) {
        throw new Error(`Pinned PR file ${check.file.filename} could not be classified as text or binary, so its change cannot be reviewed.`);
      }
      if (binary) throw new Error(check.refusal);
    }
  }
}

/**
 * Parse a pinned `git diff --full-index` patch, proving every block became
 * exactly one file. A binary block becomes a patchless file bound to its blob id.
 */
export function parsePinnedPatch(rawDiff: string): Diff {
  return parsePinnedBlocks(rawDiff).diff;
}

function parsePinnedBlocks(rawDiff: string): { diff: Diff; metadataChecks: MetadataCheck[] } {
  // The parser proves each header against its path metadata (or exact
  // same-path symmetry). Counting blocks alone cannot detect wrong identities.
  const diff = parseDiffFromString(rawDiff);
  const blocks = rawDiff.split(/^diff --git /m).filter(Boolean);
  if (blocks.length !== diff.files.length || new Set(diff.files.map(file => file.filename)).size !== blocks.length) {
    throw new Error('Pinned PR patch parsing was incomplete; unsupported or ambiguous filenames cannot be skipped.');
  }
  const metadataChecks: MetadataCheck[] = [];
  for (const [index, file] of diff.files.entries()) {
    const block = blocks[index]!;
    const ids = /^index ([a-f0-9]+)\.\.([a-f0-9]+)/m.exec(block);
    if (ids) file.blobSha = /^0+$/.test(ids[2]!) ? ids[1]! : ids[2]!;
    if (/^Binary files /m.test(block)) {
      if (!isExactBinaryBlock(block, file)) throw new Error(`Pinned PR patch has a malformed binary change for ${file.filename}.`);
      refuseRunnableBinary(block, file);
      file.binary = true;
      continue;
    }
    if (file.patch === '' && file.status !== 'deleted') {
      const refusal = runnableBinaryRefusal(file.filename, /^new mode (\d+)$/m.exec(block)?.[1], file.status === 'renamed');
      if (refusal) metadataChecks.push({ file, refusal });
    }
    if (file.patch) {
      if (!parseUnifiedDiff(file.patch).ok) throw new Error(`Pinned PR patch is incomplete for ${file.filename}.`);
      const lines = file.patch.split('\n');
      file.additions = lines.filter(line => line.startsWith('+')).length;
      file.deletions = lines.filter(line => line.startsWith('-')).length;
    }
  }
  return { diff, metadataChecks };
}

/**
 * Interpreters accept arbitrary bytes in comments, so content alone cannot
 * prove a file is not code. A binary that stays in the tree leaves review only
 * when its name is no known source or text language and it is not executable.
 * A deletion runs nothing, so it always leaves review.
 */
function refuseRunnableBinary(block: string, file: FileChange): void {
  if (file.status === 'deleted') return;
  const mode = (/^new (?:file )?mode (\d+)$/m.exec(block) ?? /^index [0-9a-f]+\.\.[0-9a-f]+ (\d+)$/m.exec(block))?.[1];
  const refusal = runnableBinaryRefusal(file.filename, mode);
  if (refusal) throw new Error(refusal);
}

/**
 * Why a binary at this path and mode cannot leave review, if it cannot. A
 * mode change alone keeps its path, so only a content change or a rename
 * checks the name.
 */
export function runnableBinaryRefusal(filename: string, mode: string | undefined, checkName = true): string | undefined {
  const language = detectLanguage(filename);
  if (checkName && language !== 'generic') {
    return `Pinned PR file ${filename} is ${language} source that Git prints as binary, so its change cannot be reviewed; keep the binary under a generic name.`;
  }
  if (mode === '100755') {
    return `Pinned PR file ${filename} is executable (mode 100755); clear its executable bit (git update-index --chmod=-x -- ${filename}) so the binary can be left out of review.`;
  }
  return undefined;
}

/**
 * A binary block carries no patch, a full blob id and exactly one closing
 * `Binary files … differ` line naming this file, so it cannot hide a text hunk.
 */
function isExactBinaryBlock(block: string, file: FileChange): boolean {
  return file.patch === '' && file.blobSha !== undefined && FULL_OBJECT_ID.test(file.blobSha) &&
    block.match(/^Binary files /gm)?.length === 1 &&
    binaryChangeLines(file).some(line => block.endsWith(`\n${line}\n`));
}

const HOSTED_GIT_TIMEOUT_MS = 180_000;
const HOSTED_GIT_STORAGE_BYTES = 512 * 1024 * 1024;
const HOSTED_TIME_BOUND = `Hosted PR acquisition exceeded its ${HOSTED_GIT_TIMEOUT_MS / 1000}-second time bound.`;
const HOSTED_STORAGE_BOUND = `Hosted PR acquisition exceeded its ${HOSTED_GIT_STORAGE_BYTES / 1024 / 1024} MB object storage bound.`;

/**
 * Read GitHub's pinned comparison in a disposable object database. The API
 * supplies the merge base; depth-one snapshots must never infer ancestry.
 * Blobless snapshots omit unchanged file contents; Git's promisor machinery
 * fetches the changed blobs needed by diff inside the same bounded process.
 * No PR checkout, config, hooks, credential helper, or submodule is executed.
 */
export async function loadHostedPinnedGitDiff(
  options: PinnedGitDiffOptions & { expectedMergeBaseSha: string; token?: string }
): Promise<Diff & { mergeBaseSha: string }> {
  const maxBytes = validateDiffCapacity(options.maxBytes);
  const origin = `https://github.com/${options.owner}/${options.repo}.git`;
  if (githubRepository(origin) !== `${options.owner}/${options.repo}`.toLowerCase() ||
    ![options.baseSha, options.headSha, options.expectedMergeBaseSha].every(sha => /^[a-f0-9]{40}$/.test(sha)) ||
    (options.token !== undefined && (typeof options.token !== 'string' || /[\r\n\0]/.test(options.token)))) {
    throw new Error('Hosted PR acquisition requires a GitHub repository, exact comparison commits and a valid optional token.');
  }
  const cwd = await mkdtemp(join(tmpdir(), 'rcl-pr-objects-'));
  const deadline = Date.now() + HOSTED_GIT_TIMEOUT_MS;
  // Do not inherit Git tracing, alternate object databases, injected config or
  // credential helpers. Authorization exists only in the child's environment.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_')));
  Object.assign(env, { GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: process.platform === 'win32' ? 'NUL' : '/dev/null',
    GIT_TERMINAL_PROMPT: '0', GIT_ALLOW_PROTOCOL: 'https', GIT_CONFIG_COUNT: '0', GIT_ATTR_NOSYSTEM: '1' });
  const token = options.token?.trim();
  if (token) Object.assign(env, { GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: `http.${origin}.extraHeader`,
    GIT_CONFIG_VALUE_0: `Authorization: Basic ${Buffer.from(`x-access-token:${token}`).toString('base64')}` });
  const argsPrefix = ['--no-replace-objects', '-c', `core.hooksPath=${join(cwd, 'disabled-hooks')}`, '-c', 'credential.helper=',
    '-c', 'http.followRedirects=false', '-c', 'http.sslVerify=true', '-c', 'submodule.recurse=false',
    '-c', 'gc.auto=0', '-c', 'maintenance.auto=false', '-c', 'fetch.unpackLimit=0'];
  const readGit = (args: string[], bound = 16_384) => runHostedGit(
    [...argsPrefix, ...args], cwd, env, deadline, bound
  );
  try {
    await readGit(['init', '--bare', '--template=', '--quiet', '.']);
    await readGit(['remote', 'add', 'origin', origin]);
    if ((await readGit(['config', '--get', 'remote.origin.url'])).trim() !== origin) {
      throw new Error('Hosted PR repository identity did not match.');
    }
    await readGit(['fetch', '--quiet', '--depth=1', '--filter=blob:none', '--no-tags', '--no-recurse-submodules',
      '--no-write-fetch-head', '--no-auto-maintenance', 'origin',
      ...new Set([options.headSha, options.expectedMergeBaseSha])]);
    for (const sha of [options.headSha, options.expectedMergeBaseSha]) {
      if ((await readGit(['rev-parse', '--verify', `${sha}^{commit}`])).trim() !== sha) {
        throw new Error('Hosted PR acquisition did not return the exact comparison commits.');
      }
    }
    const isUtf8Blob = (sha: string) => blobIsUtf8([...argsPrefix, 'cat-file', 'blob', sha], cwd, env, deadline - Date.now(),
      () => new HostedFetchBoundError(HOSTED_TIME_BOUND));
    return await readPinnedPatch(readGit, isUtf8Blob, options.expectedMergeBaseSha, options.headSha, maxBytes);
  } finally {
    await rm(cwd, { recursive: true, force: true });
  }
}

async function repositoryBytes(directory: string): Promise<number> {
  let bytes = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    try {
      bytes += entry.isDirectory() ? await repositoryBytes(path) : (await stat(path)).size;
    } catch (error) {
      // Git atomically renames temporary pack/index files during acquisition.
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    if (bytes > HOSTED_GIT_STORAGE_BYTES) return bytes;
  }
  return bytes;
}

/** Bound subprocess output, elapsed time and retained object bytes; redact all Git errors. */
async function runHostedGit(
  args: string[], cwd: string, env: NodeJS.ProcessEnv, deadline: number, maxBytes: number
): Promise<string> {
  if (Date.now() >= deadline) throw new HostedFetchBoundError(HOSTED_TIME_BOUND);
  return new Promise((resolve, reject) => {
    const child = spawn('git', args, { cwd, env, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    const chunks: Buffer[] = [];
    let outputBytes = 0, errorBytes = 0, failure: string | undefined, closed = false;
    let diagnosticTail = '';
    let storageCheck: Promise<void> | undefined;
    const stop = (message: string) => {
      failure ??= message;
      if (closed) return;
      try {
        if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL');
        else child.kill('SIGKILL');
      } catch { /* The child may already have exited. */ }
    };
    child.stdout.on('data', (data: Buffer) => {
      outputBytes += data.length;
      if (outputBytes > maxBytes) stop('Hosted PR acquisition exceeded its output byte bound.');
      else chunks.push(data);
    });
    child.stderr.on('data', (data: Buffer) => {
      errorBytes += data.length;
      if (errorBytes > 65_536) {
        stop('Hosted PR acquisition exceeded its diagnostic byte bound.');
        return;
      }
      // Git otherwise warns and silently downloads full snapshots when the
      // server lacks filtering. Detect split writes too, including a nested
      // promisor fetch launched by diff, and never expose its diagnostics.
      const diagnostic = diagnosticTail + data.toString('utf8');
      if (diagnostic.includes('filtering not recognized by server, ignoring')) {
        stop('Hosted PR acquisition requires server support for object filtering.');
      }
      diagnosticTail = diagnostic.slice(-128);
    });
    const timer = setTimeout(() => stop(HOSTED_TIME_BOUND), deadline - Date.now());
    const monitor = setInterval(() => {
      if (storageCheck) return;
      storageCheck = repositoryBytes(cwd).then(bytes => {
        if (bytes > HOSTED_GIT_STORAGE_BYTES) stop(HOSTED_STORAGE_BOUND);
      }, () => stop('Hosted PR acquisition could not verify its object storage bound.')).finally(() => { storageCheck = undefined; });
    }, 100);
    child.once('error', () => { failure ??= 'Hosted PR Git process could not start.'; });
    child.once('close', (code) => {
      closed = true;
      clearTimeout(timer); clearInterval(monitor);
      void (async () => {
        await storageCheck;
        // Also check quick commands which completed between monitor ticks.
        if (await repositoryBytes(cwd) > HOSTED_GIT_STORAGE_BYTES) failure ??= HOSTED_STORAGE_BOUND;
        if (failure === HOSTED_TIME_BOUND || failure === HOSTED_STORAGE_BOUND) reject(new HostedFetchBoundError(failure));
        else if (failure || code !== 0) reject(new Error(failure ?? 'Hosted PR Git acquisition failed.'));
        else {
          try { resolve(decodeGitText(Buffer.concat(chunks))); } catch (error) { reject(error); }
        }
      })().catch(() => reject(new Error('Hosted PR acquisition could not verify its object storage bound.')));
    });
  });
}
