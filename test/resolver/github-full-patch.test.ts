import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Octokit } from '@octokit/rest';
import { fetchPRDiff } from '../../src/resolver/github.js';
import { HostedFetchBoundError, loadHostedPinnedGitDiff, loadPinnedGitDiff, PinnedGitObjectsUnavailableError } from '../../src/resolver/git.js';
import type { FileChange } from '../../src/resolver/types.js';
import { resolveReviewTarget } from '../../src/resolver/target.js';
import { buildRunHeader } from '../../src/report/run-header.js';

vi.mock('../../src/resolver/git.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/resolver/git.js')>(),
  loadPinnedGitDiff: vi.fn(), loadHostedPinnedGitDiff: vi.fn(),
}));

const target = { owner: 'o', repo: 'r', number: 1 };
const base = 'a'.repeat(40), head = 'b'.repeat(40), mergeBase = 'c'.repeat(40);
const complete: FileChange = { filename: 'a.ex', status: 'modified', additions: 1, deletions: 1,
  patch: '@@ -1 +1 @@\n-old\n+new', language: 'elixir' };
function diffStream(rawDiff: string) {
  return new ReadableStream<Uint8Array>({ start(controller) {
    controller.enqueue(Buffer.from(rawDiff));
    controller.close();
  } });
}
function fixture(files: object[] = [complete], rawDiff?: string) {
  const pr = { title: 'Review', body: '', user: { login: 'author' },
    base: { ref: 'main', sha: base }, head: { ref: 'feature', sha: head },
    html_url: 'https://github.com/o/r/pull/1', labels: [], draft: false, changed_files: files.length };
  const get = vi.fn().mockResolvedValue({ data: pr });
  const compare = vi.fn().mockResolvedValue({ data: { files, merge_base_commit: { sha: mergeBase } } });
  if (rawDiff !== undefined) compare.mockResolvedValueOnce({ data: { files, merge_base_commit: { sha: mergeBase } } })
    .mockResolvedValueOnce({ data: diffStream(rawDiff) });
  const paginate = vi.fn().mockResolvedValue(files);
  const client = { pulls: { get, listFiles: {} }, repos: { compareCommitsWithBasehead: compare }, paginate } as unknown as Octokit;
  return { pr, get, compare, paginate, client };
}
beforeEach(() => {
  vi.mocked(loadPinnedGitDiff).mockReset();
  vi.mocked(loadHostedPinnedGitDiff).mockReset();
  vi.mocked(loadPinnedGitDiff).mockResolvedValue({ source: 'local', files: [complete],
    rawDiff: 'full pinned patch', mergeBaseSha: mergeBase });
  vi.mocked(loadHostedPinnedGitDiff).mockResolvedValue({ source: 'local', files: [complete],
    rawDiff: 'hosted pinned patch', mergeBaseSha: mergeBase });
});

afterEach(() => { vi.unstubAllEnvs(); });

describe('authoritative PR patch acquisition', () => {
  it('uses pinned local objects for explicit capacity even when the API could return patches', async () => {
    const f = fixture();
    const diff = await fetchPRDiff(target, undefined, f.client, { maxDiffBytes: 16 * 1024 * 1024, cwd: '/repo' });
    expect(loadPinnedGitDiff).toHaveBeenCalledWith({ owner: 'o', repo: 'r', baseSha: base, headSha: head,
      maxBytes: 16 * 1024 * 1024, cwd: '/repo', expectedMergeBaseSha: mergeBase });
    expect(f.compare).toHaveBeenCalledWith({ owner: 'o', repo: 'r', basehead: `${base}...${head}` });
    expect(f.paginate).not.toHaveBeenCalled();
    expect(loadHostedPinnedGitDiff).not.toHaveBeenCalled();
    expect(f.get).toHaveBeenCalledTimes(2);
    expect(diff).toMatchObject({ source: 'github', rawDiff: 'full pinned patch',
      metadata: { headSha: head, baseSha: base, mergeBaseSha: mergeBase } });
  });

  describe('generated paths left out of an over-capacity patch (RCL-209) alongside pinned acquisition', () => {
    const hugePatch = `@@ -1 +1,70000 @@\n-x\n${Array.from({ length: 70_000 }, (_, i) => `+line ${i}`).join('\n')}\n`;
    const spec: FileChange = { filename: 'spec/infraone.json', status: 'modified', additions: 70_000, deletions: 1,
      patch: hugePatch, language: 'json', blobSha: 'e'.repeat(40) };
    function withAttributes(f: ReturnType<typeof fixture>) {
      const getTree = vi.fn().mockResolvedValue({ data: { truncated: false, tree: [
        { type: 'blob', path: '.gitattributes', mode: '100644', sha: 'f'.repeat(40), size: 38 }] } });
      const getBlob = vi.fn().mockResolvedValue({ data: { encoding: 'base64',
        content: Buffer.from('spec/infraone.json linguist-generated\n').toString('base64') } });
      (f.client as unknown as { git: object }).git = { getTree, getBlob };
      return { getTree, getBlob };
    }

    it('reviews everything under an explicit capacity: nothing is left out and no attributes are read', async () => {
      const f = fixture([complete, complete]);
      const git = withAttributes(f);
      vi.mocked(loadPinnedGitDiff).mockResolvedValue({ source: 'local', files: [complete, spec],
        rawDiff: 'full pinned patch', mergeBaseSha: mergeBase });
      const diff = await fetchPRDiff(target, undefined, f.client, { maxDiffBytes: 16 * 1024 * 1024 });
      expect(git.getTree).not.toHaveBeenCalled();
      expect(diff.metadata?.leftOut).toBeUndefined();
      expect(diff.files.find(file => file.filename === 'spec/infraone.json')?.patch).toBe(hugePatch);
      expect(diff.rawDiff).toBe('full pinned patch');
    });

    it('still leaves a generated path out of an over-cap patch recovered from pinned objects, without a stale raw diff', async () => {
      const f = fixture([{ filename: 'spec/infraone.json', status: 'modified', additions: 0, deletions: 0, sha: 'e'.repeat(40) }]);
      const git = withAttributes(f);
      vi.mocked(loadPinnedGitDiff).mockResolvedValue({ source: 'local', files: [spec],
        rawDiff: 'full pinned patch', mergeBaseSha: mergeBase });
      const diff = await fetchPRDiff(target, undefined, f.client);
      expect(git.getTree).toHaveBeenCalledWith(expect.objectContaining({ tree_sha: base }));
      expect(diff.files).toEqual([expect.objectContaining({ filename: 'spec/infraone.json', patch: '' })]);
      expect(diff.metadata?.leftOut).toMatchObject({ reason: 'linguist-generated', ref: base, count: 1 });
      expect(diff).not.toHaveProperty('rawDiff');
    });
  });

  it('recovers changed text whose API patch and all line counts were omitted', async () => {
    const f = fixture([{ filename: 'a.ex', status: 'modified', additions: 0, deletions: 0, sha: 'd'.repeat(40) }],
      'diff --git a/a.ex b/a.ex\nindex eeeeeee..ddddddd 100644\n--- a/a.ex\n+++ b/a.ex\n@@ -1 +1 @@\n-old\n+new\n');
    const diff = await fetchPRDiff(target, undefined, f.client);
    expect(diff.files[0]).toMatchObject({ patch: complete.patch, additions: 1, deletions: 1 });
    expect(loadPinnedGitDiff).toHaveBeenCalledOnce();
  });

  it('recovers a nonempty but truncated API patch', async () => {
    const f = fixture([{ ...complete, additions: 2 }]);
    await fetchPRDiff(target, undefined, f.client);
    expect(loadPinnedGitDiff).toHaveBeenCalledOnce();
  });

  it('retains remote-only compatibility for structurally complete API patches', async () => {
    const f = fixture();
    await fetchPRDiff(target, undefined, f.client);
    expect(loadPinnedGitDiff).not.toHaveBeenCalled();
  });

  it.each([
    { filename: 'renamed.dat', previous_filename: 'original.dat', status: 'renamed', raw: 'similarity index 100%\nrename from original.dat\nrename to renamed.dat\n' },
    { filename: 'script.sh', status: 'modified', raw: 'old mode 100755\nnew mode 100644\n' },
  ])('keeps patchless zero-line $filename changes remotely reviewable with blob binding', async ({ raw, ...file }) => {
    const sha = 'd'.repeat(40);
    const f = fixture([{ ...file, additions: 0, deletions: 0, sha }],
      `diff --git a/${file.previous_filename ?? file.filename} b/${file.filename}\n${raw}`);
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new PinnedGitObjectsUnavailableError('missing objects'));
    const diff = await fetchPRDiff(target, undefined, f.client);
    expect(diff.files[0]).toMatchObject({ filename: file.filename, status: file.status,
      additions: 0, deletions: 0, patch: '', blobSha: sha });
    if ('previous_filename' in file) expect(diff.files[0]?.previousFilename).toBe(file.previous_filename);
    expect(loadPinnedGitDiff).not.toHaveBeenCalled();
    expect(loadHostedPinnedGitDiff).not.toHaveBeenCalled();
    expect(f.get).toHaveBeenCalledTimes(1);
    expect(f.compare).toHaveBeenLastCalledWith(expect.objectContaining({ owner: 'o', repo: 'r',
      basehead: `${base}...${head}`, mediaType: { format: 'diff' },
      request: expect.objectContaining({ parseSuccessResponseBody: false }) }));
  });

  it.each([
    { name: 'a tab in a mode-only change', filename: 'a\tb.sh', status: 'modified',
      raw: 'diff --git "a/a\\tb.sh" "b/a\\tb.sh"\nold mode 100755\nnew mode 100644\n' },
    { name: 'a pure rename to a quoted name', filename: 'caf\u00e9.dat', previous_filename: 'cafe.dat', status: 'renamed',
      raw: 'diff --git a/cafe.dat "b/caf\\303\\251.dat"\nsimilarity index 100%\nrename from cafe.dat\nrename to "caf\\303\\251.dat"\n' },
    { name: 'a non-ASCII rename Git left unquoted (core.quotepath=false)', filename: 'caf\u00e9.dat', previous_filename: 'cafe.dat', status: 'renamed',
      raw: 'diff --git a/cafe.dat b/caf\u00e9.dat\nsimilarity index 100%\nrename from cafe.dat\nrename to caf\u00e9.dat\n' },
  ])('certifies a patchless change whose Git header quotes the path: $name', async ({ raw, name: _name, ...file }) => {
    const sha = 'd'.repeat(40);
    const f = fixture([{ ...file, additions: 0, deletions: 0, sha }], raw);
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new PinnedGitObjectsUnavailableError('missing objects'));
    const diff = await fetchPRDiff(target, undefined, f.client);
    expect(diff.files[0]).toMatchObject({ filename: file.filename, additions: 0, deletions: 0, patch: '', blobSha: sha });
    expect(loadPinnedGitDiff).not.toHaveBeenCalled();
    expect(loadHostedPinnedGitDiff).not.toHaveBeenCalled();
  });

  it.each([
    { name: 'a pure rename to a source path', filename: 'run.sh', previous_filename: 'payload.bin', status: 'renamed',
      raw: 'diff --git a/payload.bin b/run.sh\nsimilarity index 100%\nrename from payload.bin\nrename to run.sh\n' },
    { name: 'a mode change to executable', filename: 'payload.bin', status: 'modified',
      raw: 'diff --git a/payload.bin b/payload.bin\nold mode 100644\nnew mode 100755\n' },
  ])('reads $name from git, where a binary is refused (RCL-260)', async ({ raw, name: _name, ...file }) => {
    const f = fixture([{ ...file, additions: 0, deletions: 0, sha: 'd'.repeat(40) }], raw);
    await fetchPRDiff(target, undefined, f.client);
    expect(loadPinnedGitDiff).toHaveBeenCalledOnce();
  });

  it.each([
    'diff --git a/other.png b/other.png\nindex eeeeeee..ddddddd 100644\nBinary files a/other.png and b/other.png differ\n',
    'diff --git a/logo.png b/logo.png\nindex eeeeeee..ffffff0 100644\nBinary files a/logo.png and b/logo.png differ\n',
    'diff --git a/logo.png b/logo.png\nold mode 100644\nnew mode 100755\n@@ -1 +1 @@\n-old\n+new\n',
    'diff --git a/logo.png b/logo.png\nindex eeeeeee..ddddddd 100644\nBinary files a/logo.png and b/logo.png differ',
  ])('does not certify ambiguous or mismatched patchless comparison blocks (%#)', async rawDiff => {
    const f = fixture([{ filename: 'logo.png', status: 'modified', additions: 0, deletions: 0, sha: 'd'.repeat(40) }], rawDiff);
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new PinnedGitObjectsUnavailableError('missing objects'));
    vi.mocked(loadHostedPinnedGitDiff).mockRejectedValue(new Error('complete patch unavailable'));
    await expect(fetchPRDiff(target, undefined, f.client)).rejects.toThrow('complete PR patch');
  });

  it('cancels oversized raw comparisons and refuses patchless fallback', async () => {
    const file = { filename: 'logo.png', status: 'modified', additions: 0, deletions: 0, sha: 'd'.repeat(40) };
    const f = fixture([file]);
    const cancel = vi.fn();
    const stream = new ReadableStream<Uint8Array>({ start(controller) {
      controller.enqueue(new Uint8Array(10 * 1024 * 1024 + 1));
    }, cancel });
    f.compare.mockResolvedValueOnce({ data: { files: [file] } }).mockResolvedValueOnce({ data: stream });
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new PinnedGitObjectsUnavailableError('missing objects'));
    vi.mocked(loadHostedPinnedGitDiff).mockRejectedValue(new Error('complete patch unavailable'));
    await expect(fetchPRDiff(target, undefined, f.client)).rejects.toThrow('complete PR patch');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('recovers missing textual patches even when a blob SHA is present', async () => {
    const f = fixture([{ filename: 'a.ex', status: 'modified', additions: 1, deletions: 1, sha: 'd'.repeat(40) }]);
    const diff = await fetchPRDiff(target, undefined, f.client);
    expect(diff.files[0]?.patch).toBe(complete.patch);
    expect(loadPinnedGitDiff).toHaveBeenCalledOnce();
  });

  it('requires pinned objects for patchless blob-bound files with explicit capacity', async () => {
    const f = fixture([{ filename: 'logo.png', status: 'modified', additions: 0, deletions: 0, sha: 'd'.repeat(40) }]);
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new Error('binary patch cannot be reviewed exhaustively'));
    await expect(fetchPRDiff(target, undefined, f.client, { maxDiffBytes: 16 * 1024 * 1024 }))
      .rejects.toThrow('binary patch cannot be reviewed exhaustively');
    expect(loadPinnedGitDiff).toHaveBeenCalledOnce();
  });

  it('never falls back to incomplete API patches when pinned local acquisition fails', async () => {
    const f = fixture([{ filename: 'a.ex', status: 'modified', additions: 0, deletions: 0 }]);
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new Error('Pinned PR repository mismatch'));
    await expect(fetchPRDiff(target, undefined, f.client)).rejects.toThrow('complete PR patch');
  });

  it('rejects PR movement while loading exact local objects', async () => {
    const f = fixture();
    f.get.mockResolvedValueOnce({ data: f.pr }).mockResolvedValue({ data: { ...f.pr, head: { ...f.pr.head, sha: 'd'.repeat(40) } } });
    await expect(fetchPRDiff(target, undefined, f.client, { maxDiffBytes: 16 * 1024 * 1024 })).rejects.toThrow('moved');
  });

  it('rejects an incomplete local parse before returning review inputs', async () => {
    const f = fixture([complete, { ...complete, filename: 'b.ex' }]);
    await expect(fetchPRDiff(target, undefined, f.client, { maxDiffBytes: 16 * 1024 * 1024 })).rejects.toThrow('incomplete');
  });

  it('uses hosted exact objects only when explicit capacity lacks local objects', async () => {
    const f = fixture();
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new PinnedGitObjectsUnavailableError('missing objects'));
    const diff = await fetchPRDiff(target, 'test-token', f.client, { maxDiffBytes: 16 * 1024 * 1024 });
    expect(loadHostedPinnedGitDiff).toHaveBeenCalledWith({ owner: 'o', repo: 'r', baseSha: base,
      headSha: head, expectedMergeBaseSha: mergeBase, maxBytes: 16 * 1024 * 1024, token: 'test-token' });
    expect(diff.rawDiff).toBe('hosted pinned patch');
    expect(f.get).toHaveBeenCalledTimes(2);
  });

  it('recovers omitted text remotely with the ordinary default capacity', async () => {
    const f = fixture([{ ...complete, patch: undefined }]);
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new PinnedGitObjectsUnavailableError('outside matching clone'));
    const diff = await fetchPRDiff(target, 'test-token', f.client);
    expect(diff.rawDiff).toBe('hosted pinned patch');
    expect(diff.files[0]?.patch).toBe(complete.patch);
    expect(loadHostedPinnedGitDiff).toHaveBeenCalledWith({ owner: 'o', repo: 'r', baseSha: base,
      headSha: head, expectedMergeBaseSha: mergeBase, token: 'test-token' });
    expect(f.get).toHaveBeenCalledTimes(2);
  });

  it('resolves exact ancestry for ordinary hosted recovery after the file listing fallback', async () => {
    const f = fixture([{ ...complete, patch: undefined }]);
    f.compare.mockRejectedValueOnce(new Error('initial comparison unavailable'));
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new PinnedGitObjectsUnavailableError('outside matching clone'));
    await fetchPRDiff(target, 'test-token', f.client);
    expect(f.compare).toHaveBeenCalledTimes(2);
    expect(f.compare).toHaveBeenLastCalledWith({ owner: 'o', repo: 'r', basehead: `${base}...${head}` });
    expect(loadHostedPinnedGitDiff).toHaveBeenCalledWith(expect.objectContaining({ expectedMergeBaseSha: mergeBase }));
  });

  it('allows anonymous public hosted acquisition with explicit capacity', async () => {
    vi.stubEnv('GITHUB_TOKEN', '');
    const f = fixture();
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new PinnedGitObjectsUnavailableError('outside matching clone'));
    const diff = await fetchPRDiff(target, undefined, f.client, { maxDiffBytes: 16 * 1024 * 1024 });
    expect(diff.rawDiff).toBe('hosted pinned patch');
    expect(loadHostedPinnedGitDiff).toHaveBeenCalledWith(expect.objectContaining({ expectedMergeBaseSha: mergeBase,
      maxBytes: 16 * 1024 * 1024 }));
    expect(vi.mocked(loadHostedPinnedGitDiff).mock.calls[0]?.[0].token).toBeUndefined();
  });

  it('reuses an injected client credential for private hosted acquisition', async () => {
    vi.stubEnv('GITHUB_TOKEN', '');
    const f = fixture();
    const auth = vi.fn().mockResolvedValue({ type: 'token', token: 'client-fixture-token' });
    Object.assign(f.client, { auth });
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new PinnedGitObjectsUnavailableError('outside matching clone'));
    await fetchPRDiff(target, undefined, f.client, { maxDiffBytes: 16 * 1024 * 1024 });
    expect(loadHostedPinnedGitDiff).toHaveBeenCalledWith(expect.objectContaining({ token: 'client-fixture-token' }));
    expect(auth).toHaveBeenCalledOnce();
  });

  it('requires an authoritative comparison before either object reader runs', async () => {
    const f = fixture();
    f.compare.mockResolvedValue({ data: { files: [complete] } });
    await expect(fetchPRDiff(target, 'test-token', f.client, { maxDiffBytes: 16 * 1024 * 1024 })).rejects.toThrow('merge base');
    expect(loadPinnedGitDiff).not.toHaveBeenCalled();
    expect(loadHostedPinnedGitDiff).not.toHaveBeenCalled();
  });

  it('does not retry hosted acquisition for a malformed or oversized local patch', async () => {
    const f = fixture();
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new Error('output bound'));
    await expect(fetchPRDiff(target, 'test-token', f.client, { maxDiffBytes: 16 * 1024 * 1024 })).rejects.toThrow('output bound');
    expect(loadHostedPinnedGitDiff).not.toHaveBeenCalled();
  });

  it('rejects movement and mismatched hosted comparison inputs', async () => {
    const f = fixture();
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new PinnedGitObjectsUnavailableError('missing objects'));
    vi.mocked(loadHostedPinnedGitDiff).mockResolvedValue({ source: 'local', files: [complete], mergeBaseSha: base });
    await expect(fetchPRDiff(target, 'test-token', f.client, { maxDiffBytes: 16 * 1024 * 1024 })).rejects.toThrow('merge base disagrees');
    f.get.mockResolvedValueOnce({ data: f.pr }).mockResolvedValue({ data: { ...f.pr, head: { ...f.pr.head, sha: 'd'.repeat(40) } } });
    await expect(fetchPRDiff(target, 'test-token', f.client, { maxDiffBytes: 16 * 1024 * 1024 })).rejects.toThrow('moved');
  });
});

describe('binary files recorded in the evidence (RCL-243)', () => {
  const logo: FileChange = { filename: 'logo.png', status: 'added', additions: 0, deletions: 0, patch: '',
    language: 'unknown', blobSha: 'd'.repeat(40), binary: true };

  it('lists the binaries of a pinned patch by path and blob id and still reviews the text', async () => {
    const f = fixture([complete, complete]);
    vi.mocked(loadPinnedGitDiff).mockResolvedValue({ source: 'local', files: [complete, logo],
      rawDiff: 'full pinned patch', mergeBaseSha: mergeBase });
    const diff = await fetchPRDiff(target, undefined, f.client, { maxDiffBytes: 16 * 1024 * 1024 });
    expect(diff.metadata?.binaryFiles).toEqual({ count: 1, files: [{ path: 'logo.png', blobSha: 'd'.repeat(40) }] });
    expect(diff.files.find(file => file.filename === 'a.ex')?.patch).toBe(complete.patch);
    const runTarget = await resolveReviewTarget(diff, undefined, {});
    const header = buildRunHeader({ rclVersion: 'test', command: 'review', target: runTarget, diff, roster: [],
      config: {} as never, thresholds: { minConsensusScore: 0, minConfidence: 0, dedupeLineWindow: 0, jaccardThreshold: 0 },
      gating: { mode: 'severity', minModels: 1 } as never, runner: { kind: 'human' },
      startedAt: new Date(0), finishedAt: new Date(0), ciExitCode: 0 } as never);
    expect(header.target.binary_files).toEqual({ count: 1, files: [{ path: 'logo.png', blob_sha: 'd'.repeat(40) }] });
  });

  it('caps the listed binaries at 100 sorted paths while counting all of them', async () => {
    const many = Array.from({ length: 130 }, (_, i) => ({ ...logo, filename: `img/${String(129 - i).padStart(3, '0')}.png` }));
    const f = fixture([complete, ...many]);
    vi.mocked(loadPinnedGitDiff).mockResolvedValue({ source: 'local', files: [complete, ...many],
      rawDiff: 'full pinned patch', mergeBaseSha: mergeBase });
    const diff = await fetchPRDiff(target, undefined, f.client, { maxDiffBytes: 16 * 1024 * 1024 });
    expect(diff.metadata?.binaryFiles?.count).toBe(130);
    expect(diff.metadata?.binaryFiles?.files).toHaveLength(100);
    expect(diff.metadata?.binaryFiles?.files[0]?.path).toBe('img/000.png');
  });

  it('reads a binary change from git even when the GitHub comparison prints it as binary', async () => {
    const sha = 'd'.repeat(40);
    const files = [{ filename: 'logo.png', status: 'added', additions: 0, deletions: 0, sha }];
    const f = fixture(files, 'diff --git a/logo.png b/logo.png\nnew file mode 100644\nindex 0000000..ddddddd\nBinary files /dev/null and b/logo.png differ\n');
    vi.mocked(loadPinnedGitDiff).mockResolvedValue({ source: 'local', files: [logo], rawDiff: 'full pinned patch', mergeBaseSha: mergeBase });
    const diff = await fetchPRDiff(target, undefined, f.client);
    expect(loadPinnedGitDiff).toHaveBeenCalledOnce();
    expect(diff.metadata?.binaryFiles).toEqual({ count: 1, files: [{ path: 'logo.png', blobSha: sha }] });
  });

  it('names the fetch bound and the binary size when the PR binaries do not fit the hosted fetch', async () => {
    const files = [['a.png', 'added'], ['b.png', 'modified'], ['old.png', 'removed']].map(([filename, status], index) =>
      ({ filename, status, additions: 0, deletions: 0, sha: String(index + 1).repeat(40) }));
    const f = fixture(files);
    const graphql = vi.fn().mockResolvedValue({ repository: { b0: { byteSize: 400 * 1024 * 1024, isBinary: true },
      b1: { byteSize: 150 * 1024 * 1024, isBinary: true }, b2: { byteSize: 50 * 1024 * 1024, isBinary: true } } });
    (f.client as unknown as { graphql: unknown }).graphql = graphql;
    vi.mocked(loadPinnedGitDiff).mockRejectedValue(new PinnedGitObjectsUnavailableError('missing objects'));
    vi.mocked(loadHostedPinnedGitDiff).mockRejectedValue(new HostedFetchBoundError('Hosted PR acquisition exceeded its 512 MB object storage bound.'));
    await expect(fetchPRDiff(target, undefined, f.client)).rejects.toThrow(
      'Hosted PR acquisition exceeded its 512 MB object storage bound. The PR changes 3 binary files totalling 600.0 MB.');
    expect(graphql.mock.calls[0]?.[0]).toContain(`b2: object(oid: "${'3'.repeat(40)}")`);
  });

  it('records nothing for a PR without binaries', async () => {
    const diff = await fetchPRDiff(target, undefined, fixture().client);
    expect(diff.metadata?.binaryFiles).toBeUndefined();
  });
});
