import type { Octokit, RestEndpointMethodTypes } from '@octokit/rest';
import { sourceExceedsReviewCapacity } from '../prepare/chunker.js';
import { detectLanguage } from '../prepare/language.js';
import type { BinaryFiles, Diff, FileChange, PRMetadata } from './types.js';
import { createGitHubClient, getGitHubClientToken, getGitHubPullRequest } from './github-client.js';
import { HostedFetchBoundError, loadHostedPinnedGitDiff, loadPinnedGitDiff, PinnedGitObjectsUnavailableError } from './git.js';
import { parseUnifiedDiff } from '../prepare/unified-diff.js';
import { ancestorDirectories, generatedPathMatcher, leaveOutGenerated } from './generated-paths.js';
import { gitPathForms } from './git-paths.js';

export interface GitHubTarget {
  owner: string;
  repo: string;
  number: number;
}

/** A GitHub repository by owner and name. */
export interface RepoRef {
  owner: string;
  repo: string;
}

// GitHub's segment rules: an owner is alphanumerics and single hyphens (no
// leading or trailing hyphen); a repository is alphanumerics, `-`, `_` and
// `.`, never `.` or `..` — so neither can carry a control character, a path
// separator or a dot-segment into a request path.
export const GITHUB_OWNER_PATTERN = '[A-Za-z0-9](?:[A-Za-z0-9]|-(?=[A-Za-z0-9]))*';
export const GITHUB_REPO_PATTERN = '[A-Za-z0-9_.-]+';
const OWNER_RE = new RegExp(`^${GITHUB_OWNER_PATTERN}$`);
const REPO_RE = new RegExp(`^${GITHUB_REPO_PATTERN}$`);

/** The pair as a repository, or `null` when GitHub would not accept either segment. */
export function legalRepo(owner: string, repo: string): RepoRef | null {
  if (!OWNER_RE.test(owner) || !REPO_RE.test(repo) || repo === '.' || repo === '..') return null;
  return { owner, repo };
}

/** An `owner/repo` argument as a repository, or `null` when it is not one GitHub would accept. */
export function parseRepoName(text: string): RepoRef | null {
  const parts = text.trim().split('/');
  if (parts.length !== 2) return null;
  return legalRepo(parts[0]!, parts[1]!);
}

// Anchored: the whole target must be a PR URL (any scheme, optional www,
// optional sub-page such as /files, optional query or fragment) or the short
// owner/repo#N form with single-segment owner and repo. A local path that
// merely contains "github.com/…/pull/N" or ends in "#2" is not a PR.
const PR_URL =
  /^(?:https?:\/\/)?(?:www\.)?github\.com(?::\d+)?\/([^/\s#?]+)\/([^/\s#?]+)\/pull\/(\d+)(?:\/[^\s?#]*)?(?:[?#].*)?$/i;
const PR_SHORT = /^([^/#\s]+)\/([^/#\s]+)#(\d+)$/;

/**
 * Whether a positional target names a GitHub PR (`owner/repo#N` or a PR
 * URL). Everything else a caller passes is a local patch file — by shape,
 * not by extension, so `fix.DIFF`, `patches/fix` and `changes.txt` all route
 * to the patch loader instead of failing as an "invalid GitHub target".
 */
export function isGitHubTarget(target: string): boolean {
  return PR_URL.test(target) || PR_SHORT.test(target);
}

export function parseGitHubTarget(target: string): GitHubTarget {
  // Supports: owner/repo#123 or https://github.com/owner/repo/pull/123
  const prUrlMatch = target.match(PR_URL);
  if (prUrlMatch) {
    return {
      owner: prUrlMatch[1]!,
      repo: prUrlMatch[2]!,
      number: parseInt(prUrlMatch[3]!, 10),
    };
  }

  const shortMatch = target.match(PR_SHORT);
  if (shortMatch) {
    return {
      owner: shortMatch[1]!,
      repo: shortMatch[2]!,
      number: parseInt(shortMatch[3]!, 10),
    };
  }

  throw new Error(
    `Invalid GitHub target: "${target}". Use owner/repo#123 or a GitHub PR URL.`
  );
}

/**
 * GitHub's compare endpoint returns the changed files only in its first
 * response and caps them at 300 (paging applies to commits, not files).
 */
const COMPARE_FILE_CAP = 300;

type ChangedFile = NonNullable<
  RestEndpointMethodTypes['repos']['compareCommitsWithBasehead']['response']['data']['files']
>[number];
type PullRequest = RestEndpointMethodTypes['pulls']['get']['response']['data'];

/**
 * The PR's changed files, bound to the SHAs the PR response named.
 *
 * Preferred path: `GET /compare/{base}...{head}` — the same merge-base
 * comparison a PR shows, addressed by immutable object ids, so nothing that
 * happens to the PR after `pulls.get` can change what comes back. GitHub
 * includes at most 300 files in that response, so it is authoritative only
 * below the cap.
 *
 * Large PRs fall back to the PR-number-addressed listing (paged to 3,000
 * files), bracketed by PR reads: if the head or base moved while the pages
 * were fetched, the report is not bound. A move-and-move-back inside that
 * window is not detectable here; every PR up to the compare cap takes the
 * pinned path and has no such window.
 */
async function fetchChangedFiles(
  octokit: Octokit,
  target: GitHubTarget,
  pr: PullRequest,
  requireMergeBase: boolean
): Promise<{ files: ChangedFile[]; mergeBaseSha?: string }> {
  let mergeBaseSha: string | undefined;
  if (requireMergeBase && (![pr.base.sha, pr.head.sha].every(sha => /^[a-f0-9]{40}$/.test(sha)))) {
    throw new Error("A retained PR needs exact commits to resolve its effective merge base.");
  }
  if (requireMergeBase || pr.changed_files <= COMPARE_FILE_CAP) {
    let files: ChangedFile[] | undefined;
    try {
      const { data } = await octokit.repos.compareCommitsWithBasehead({
        owner: target.owner,
        repo: target.repo,
        basehead: `${pr.base.sha}...${pr.head.sha}`,
      });
      files = data.files ?? [];
      const comparisonBase = data.merge_base_commit?.sha;
      mergeBaseSha = typeof comparisonBase === 'string' && /^[a-f0-9]{40}$/.test(comparisonBase)
        ? comparisonBase : undefined;
    } catch {
      // A compare the API refuses (e.g. an object id it cannot resolve for
      // this repository) must not fail the review: the bracketed listing
      // below still binds the files, just less tightly.
      files = undefined;
    }
    // Complete only when it accounts for every file the PR reports; anything
    // else (the 300 cap, or an API nuance) falls through to the listing.
    if (requireMergeBase && (typeof mergeBaseSha !== "string" || !/^[a-f0-9]{40}$/.test(mergeBaseSha))) {
      throw new Error("The exact PR comparison did not provide a valid effective merge base.");
    }
    if (files !== undefined && files.length === pr.changed_files) return { files,
      ...(typeof mergeBaseSha === 'string' && /^[a-f0-9]{40}$/.test(mergeBaseSha) ? { mergeBaseSha } : {}) };
  }

  const listed: ChangedFile[] = await octokit.paginate(octokit.pulls.listFiles, {
    owner: target.owner,
    repo: target.repo,
    pull_number: target.number,
    per_page: 100,
  });
  const recheck = (await getGitHubPullRequest(octokit, target)).data;
  if (recheck.head.sha !== pr.head.sha || recheck.base.sha !== pr.base.sha) {
    throw new Error(
      `PR #${target.number} moved (${pr.base.sha}...${pr.head.sha} → ${recheck.base.sha}...${recheck.head.sha}) while its ${listed.length} files were being listed — rerun the review.`
    );
  }
  // GitHub lists at most 3,000 files; a shorter list than the PR reports is
  // an incomplete diff, and an incomplete diff must never read as reviewed.
  if (listed.length !== recheck.changed_files) {
    throw new Error(
      `PR #${target.number} reports ${recheck.changed_files} changed files but the API listed ${listed.length} — the diff is incomplete (GitHub lists at most 3,000 files), refusing to review it as if it were whole.`
    );
  }
  return { files: listed,
    ...(typeof mergeBaseSha === 'string' && /^[a-f0-9]{40}$/.test(mergeBaseSha) ? { mergeBaseSha } : {}) };
}

async function fetchMergeBaseSha(octokit: Octokit, target: GitHubTarget, pr: PullRequest): Promise<string> {
  if (![pr.base.sha, pr.head.sha].every(sha => /^[a-f0-9]{40}$/.test(sha))) {
    throw new Error('A complete PR patch requires exact GitHub comparison commits.');
  }
  const comparison = await octokit.repos.compareCommitsWithBasehead({
    owner: target.owner, repo: target.repo, basehead: `${pr.base.sha}...${pr.head.sha}`,
  });
  const mergeBaseSha = comparison.data.merge_base_commit?.sha;
  if (typeof mergeBaseSha !== 'string' || !/^[a-f0-9]{40}$/.test(mergeBaseSha)) {
    throw new Error('The exact PR comparison did not provide a valid effective merge base.');
  }
  return mergeBaseSha;
}

// A root .gitattributes is a few lines; a megabyte of one is not a policy
// file, and reading it whole would only hide a problem.
const MAX_ATTRIBUTES_BYTES = 1024 * 1024;

const ATTRIBUTES_FILE = '.gitattributes';

interface AttributesPolicy {
  /** The root file's text; `''` for a symlink (git ignores it), `undefined` when the commit has none. */
  root: string | undefined;
  /** Directories below the root that hold their own `.gitattributes`, whatever its kind. */
  directories: Set<string>;
}

/**
 * The `.gitattributes` files of one commit, from one recursive tree listing.
 * The tree, unlike the contents API, reports each entry's git mode, so a
 * symlinked file is known as one (the contents API answers a symlink to a
 * file with that file's content). Git lets a deeper file override the root
 * and the root reader does not apply it, so a file below any directory listed
 * here is never left out. Any failure propagates, and so does a listing GitHub
 * truncated: a review that silently fell back to "nothing is generated" would
 * read a different patch, and bind a different digest, than the same review on
 * a healthy API.
 */
async function readAttributesPolicy(octokit: Octokit, target: GitHubTarget, ref: string): Promise<AttributesPolicy> {
  const { data } = await octokit.git.getTree({ owner: target.owner, repo: target.repo, tree_sha: ref, recursive: 'true' });
  if (data.truncated) {
    throw new Error(`The tree of ${ref} is too large to list, so its ${ATTRIBUTES_FILE} files cannot be checked.`);
  }
  const entries = data.tree.filter((entry) =>
    entry.type === 'blob' && entry.path !== undefined && (entry.path === ATTRIBUTES_FILE || entry.path.endsWith(`/${ATTRIBUTES_FILE}`))
  );
  const directories = new Set(
    entries.filter((entry) => entry.path !== ATTRIBUTES_FILE).map((entry) => entry.path!.slice(0, -ATTRIBUTES_FILE.length - 1))
  );
  const root = entries.find((entry) => entry.path === ATTRIBUTES_FILE);
  if (root === undefined) return { root: undefined, directories };
  if (root.mode === '120000') return { root: '', directories };
  if ((root.size ?? 0) > MAX_ATTRIBUTES_BYTES) {
    throw new Error(`${ATTRIBUTES_FILE} at ${ref} exceeds ${MAX_ATTRIBUTES_BYTES.toLocaleString('en-US')} bytes.`);
  }
  if (root.sha === undefined) throw new Error(`${ATTRIBUTES_FILE} at ${ref} has no blob id.`);
  const { data: blob } = await octokit.git.getBlob({ owner: target.owner, repo: target.repo, file_sha: root.sha });
  if (blob.encoding !== 'base64') throw new Error(`${ATTRIBUTES_FILE} at ${ref} is not base64 encoded.`);
  return { root: Buffer.from(blob.content, 'base64').toString('utf8'), directories };
}

export async function fetchPRDiff(
  target: GitHubTarget,
  token?: string,
  octokitClient?: Octokit,
  options: { requireMergeBase?: boolean; maxDiffBytes?: number; cwd?: string } = {}
): Promise<Diff> {
  const octokit = octokitClient ?? await createGitHubClient(token);
  const pr = (await getGitHubPullRequest(octokit, target)).data;

  // Exact-head binding: the files come from a compare pinned to the base and
  // head object ids this very response named (see fetchChangedFiles for the
  // large-PR fallback and its bracket), so the patches belong to `head_sha`.
  let files: ChangedFile[] = [];
  let mergeBaseSha: string | undefined;
  if (options.maxDiffBytes === undefined) {
    ({ files, mergeBaseSha } = await fetchChangedFiles(octokit, target, pr, options.requireMergeBase === true));
  } else {
    // Only this immutable comparison may supply ancestry for a depth-one
    // hosted object database; the paginated file list cannot establish it.
    mergeBaseSha = await fetchMergeBaseSha(octokit, target, pr);
  }
  // Zero counts and a blob digest alone cannot distinguish metadata changes
  // from omitted text. Certify expected patchless files against the immutable
  // comparison's raw diff before allowing ordinary remote review. A binary is
  // never certified here: GitHub's binary verdict follows .gitattributes and
  // any NUL byte, so only the git read decides which binaries leave review.
  // Explicit capacity always requires the complete pinned object path.
  const patchless = options.maxDiffBytes === undefined
    ? await certifiedPatchlessFiles(octokit, target, pr, files)
    : new Set<ChangedFile>();
  let authoritative: Awaited<ReturnType<typeof loadPinnedGitDiff>> | undefined;
  if (options.maxDiffBytes !== undefined || files.some(file => !completeApiPatch(file) && !patchless.has(file))) {
    try {
      const pinned = { owner: target.owner, repo: target.repo,
        baseSha: pr.base.sha, headSha: pr.head.sha,
        ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
        ...(mergeBaseSha === undefined ? {} : { expectedMergeBaseSha: mergeBaseSha }),
        ...(options.maxDiffBytes === undefined ? {} : { maxBytes: options.maxDiffBytes }) };
      try {
        authoritative = await loadPinnedGitDiff(pinned);
      } catch (error) {
        // A malformed/oversized/binary patch or an ancestry mismatch remains a
        // refusal. Hosted retrieval only repairs missing local object storage.
        if (!(error instanceof PinnedGitObjectsUnavailableError)) throw error;
        // Ordinary recovery retains the reader's default byte ceiling. Resolve
        // ancestry from the same exact comparison if file pagination omitted it.
        mergeBaseSha ??= await fetchMergeBaseSha(octokit, target, pr);
        const hostedToken = token?.trim() || process.env['GITHUB_TOKEN']?.trim() || await getGitHubClientToken(octokit);
        try {
          authoritative = await loadHostedPinnedGitDiff({ ...pinned, expectedMergeBaseSha: mergeBaseSha,
            ...(hostedToken === undefined ? {} : { token: hostedToken }) });
        } catch (hostedError) {
          if (!(hostedError instanceof HostedFetchBoundError)) throw hostedError;
          throw new Error(`${hostedError.message} ${await describeBinarySize(octokit, target, files)}`);
        }
      }
    } catch (error) {
      throw new Error(`Cannot acquire a complete PR patch: ${error instanceof Error ? error.message : String(error)}`);
    }
    const recheck = (await getGitHubPullRequest(octokit, target)).data;
    if (recheck.head.sha !== pr.head.sha || recheck.base.sha !== pr.base.sha) {
      throw new Error(`PR #${target.number} moved while its pinned diff was read — rerun the review.`);
    }
    if (authoritative.files.length !== pr.changed_files || recheck.changed_files !== pr.changed_files) {
      throw new Error(`Pinned PR patch is incomplete: expected ${pr.changed_files} files, read ${authoritative.files.length}.`);
    }
    if (mergeBaseSha !== undefined && mergeBaseSha !== authoritative.mergeBaseSha) {
      throw new Error('Pinned PR merge base disagrees with the exact GitHub comparison.');
    }
    mergeBaseSha = authoritative.mergeBaseSha;
  }

  const metadata: PRMetadata = {
    owner: target.owner,
    repo: target.repo,
    number: target.number,
    title: pr.title,
    body: pr.body ?? '',
    author: pr.user?.login ?? 'unknown',
    base: pr.base.ref,
    head: pr.head.ref,
    headSha: pr.head.sha,
    baseSha: pr.base.sha,
    ...(mergeBaseSha ? { mergeBaseSha } : {}),
    ...(pr.merge_commit_sha ? { mergeCommitSha: pr.merge_commit_sha } : {}),
    url: pr.html_url,
    labels: pr.labels.map((l) => l.name),
    draft: pr.draft ?? false,
  };

  const changes: FileChange[] = files.map((f) => ({
    filename: f.filename,
    status: f.status as FileChange['status'],
    additions: f.additions,
    deletions: f.deletions,
    patch: f.patch ?? '',
    language: detectLanguage(f.filename),
    previousFilename: f.previous_filename,
    ...(f.sha ? { blobSha: f.sha } : {}),
  }));

  // Generated paths the base commit declares are left out of the reviewed
  // patch, but only when the full patch is more than one review can read: a
  // PR that fits is reviewed whole, whatever its files are. The base — never
  // the head — is the authority: a PR cannot switch review off for its own
  // files by editing .gitattributes, and that edit is itself reviewed. An
  // explicit capacity asks for the complete patch, so nothing is left out then.
  const reviewable: FileChange[] = authoritative?.files ?? changes;
  let leftOutResult: ReturnType<typeof leaveOutGenerated> = { files: reviewable };
  const policy = options.maxDiffBytes === undefined && sourceExceedsReviewCapacity(reviewable)
    ? await readAttributesPolicy(octokit, target, pr.base.sha)
    : undefined;
  if (policy?.root !== undefined) {
    const isGenerated = generatedPathMatcher(policy.root);
    leftOutResult = leaveOutGenerated(
      reviewable,
      (path) => isGenerated(path) && !ancestorDirectories(path).some((directory) => policy.directories.has(directory)),
      pr.base.sha
    );
  }
  const { files: fileChanges, leftOut } = leftOutResult;
  const binaryFiles = listBinaryFiles(fileChanges);

  return {
    files: fileChanges,
    metadata: { ...metadata, ...(leftOut ? { leftOut } : {}), ...(binaryFiles ? { binaryFiles } : {}) },
    source: 'github',
    // The raw diff is the complete patch; it would contradict files with paths left out.
    ...(authoritative?.rawDiff === undefined || leftOut ? {} : { rawDiff: authoritative.rawDiff }),
  };
}

const MAX_LISTED_BINARY_FILES = 100;

/** The binaries the council reads no patch for, by path and blob id, for the evidence. */
function listBinaryFiles(files: readonly FileChange[]): BinaryFiles | undefined {
  const binaries = files
    .filter((file): file is FileChange & { blobSha: string } => file.binary === true && file.blobSha !== undefined)
    .map(file => ({ path: file.filename, blobSha: file.blobSha }))
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  if (binaries.length === 0) return undefined;
  return { count: binaries.length, files: binaries.slice(0, MAX_LISTED_BINARY_FILES) };
}

function completeApiPatch(file: ChangedFile): boolean {
  if (typeof file.patch !== 'string' || file.patch.length === 0 || !parseUnifiedDiff(file.patch).ok) return false;
  let additions = 0, deletions = 0;
  for (const line of file.patch.split('\n')) {
    if (line.startsWith('+')) additions++;
    if (line.startsWith('-')) deletions++;
  }
  return additions === file.additions && deletions === file.deletions;
}

// Match the ordinary local reader's bound; cancel the HTTP stream before an
// oversized response can be accumulated or interpreted as a partial diff.
const MAX_PATCHLESS_COMPARISON_BYTES = 10 * 1024 * 1024;

/** The metadata-only changes (a pure rename or a mode change) the raw comparison proves. */
async function certifiedPatchlessFiles(
  octokit: Octokit, target: GitHubTarget, pr: PullRequest, files: ChangedFile[]
): Promise<Set<ChangedFile>> {
  const candidates = files.filter(file => (file.patch === undefined || file.patch === '') &&
    file.additions === 0 && file.deletions === 0 && /^[a-f0-9]{40}$/.test(file.sha ?? ''));
  if (candidates.length === 0 || ![pr.base.sha, pr.head.sha].every(sha => /^[a-f0-9]{40}$/.test(sha))) {
    return new Set();
  }
  try {
    const response = await octokit.repos.compareCommitsWithBasehead({
      owner: target.owner, repo: target.repo, basehead: `${pr.base.sha}...${pr.head.sha}`,
      mediaType: { format: 'diff' },
      request: { parseSuccessResponseBody: false, signal: AbortSignal.timeout(30_000) },
    });
    const body: unknown = response.data;
    if (!(body instanceof ReadableStream)) return new Set();
    const reader = body.getReader();
    const chunks: Buffer[] = [];
    let bytes = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        if (!(value instanceof Uint8Array)) return new Set();
        bytes += value.byteLength;
        if (bytes > MAX_PATCHLESS_COMPARISON_BYTES) return new Set();
        chunks.push(Buffer.from(value));
      }
    } finally {
      await reader.cancel();
      reader.releaseLock();
    }
    const rawDiff = Buffer.concat(chunks).toString('utf8');
    if (!rawDiff.startsWith('diff --git ') || !rawDiff.endsWith('\n')) return new Set();
    const blocks = rawDiff.split(/^diff --git /m).slice(1);
    const certified = new Set<ChangedFile>();
    for (const file of candidates) {
      const oldPath = file.previous_filename ?? file.filename;
      const headers = gitPathForms(`a/${oldPath}`).flatMap(old => gitPathForms(`b/${file.filename}`).map(next => `${old} ${next}\n`));
      const matching = blocks.flatMap(block => {
        const header = headers.find(candidate => block.startsWith(candidate));
        return header ? [block.slice(header.length)] : [];
      });
      if (matching.length === 1 && certifiesMetadataChange(file, matching[0]!)) certified.add(file);
    }
    return certified;
  } catch {
    // An unavailable or malformed raw comparison never licenses omission.
    return new Set();
  }
}

function certifiesMetadataChange(file: ChangedFile, body: string): boolean {
  if (!file.sha) return false;
  const lines = body.split('\n');
  if (lines.pop() !== '') return false;
  if (lines.length === 2 && /^old mode [0-7]{6}$/.test(lines[0]!) && /^new mode [0-7]{6}$/.test(lines[1]!)) {
    // A new executable bit could make a binary runnable; git checks its content.
    return file.status === 'modified' && lines[0]!.slice(9) !== lines[1]!.slice(9) && lines[1]!.slice(9) !== '100755';
  }
  // A source name could make a binary runnable; git checks its content.
  return file.status === 'renamed' && detectLanguage(file.filename) === 'generic' && file.previous_filename !== undefined && lines.length === 3 &&
    lines[0] === 'similarity index 100%' && lines[1]!.startsWith('rename from ') &&
    gitPathForms(file.previous_filename).includes(lines[1]!.slice(12)) &&
    lines[2]!.startsWith('rename to ') && gitPathForms(file.filename).includes(lines[2]!.slice(10));
}

const MEBIBYTE = 1024 * 1024;

/**
 * The size of the PR's binaries, for a refusal that names it. GitHub lists a
 * binary with no patch and no line counts; GraphQL reports its blob size
 * without downloading it.
 */
async function describeBinarySize(octokit: Octokit, target: GitHubTarget, files: ChangedFile[]): Promise<string> {
  // A deleted binary's listed blob is its old content, which the fetch reads too.
  const shas = files.filter(file => !file.patch && file.additions === 0 && file.deletions === 0 &&
    /^[a-f0-9]{40}$/.test(file.sha ?? '')).map(file => file.sha!);
  try {
    let count = 0, bytes = 0;
    for (let start = 0; start < shas.length; start += 100) {
      const batch = shas.slice(start, start + 100);
      const fields = batch.map((sha, index) => `b${index}: object(oid: "${sha}") { ... on Blob { byteSize isBinary } }`).join(' ');
      const result = await octokit.graphql<{ repository: Record<string, { byteSize: number; isBinary: boolean } | null> }>(
        `query($owner: String!, $name: String!) { repository(owner: $owner, name: $name) { ${fields} } }`,
        { owner: target.owner, name: target.repo });
      for (const blob of Object.values(result.repository)) {
        if (blob?.isBinary) { count++; bytes += blob.byteSize; }
      }
    }
    return `The PR changes ${count} binary file${count === 1 ? '' : 's'} totalling ${(bytes / MEBIBYTE).toFixed(1)} MB.`;
  } catch {
    return 'The size of the PR\'s binary files could not be read.';
  }
}
