import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { loadPinnedGitDiff, parsePinnedPatch, refuseRunnableMetadataChanges } from '../../src/resolver/git.js';
import type { FileChange } from '../../src/resolver/types.js';

const exec = promisify(execFile);
const nullDevice = process.platform === 'win32' ? 'NUL' : '/dev/null';
const env = { ...Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith('GIT_'))),
  GIT_CONFIG_GLOBAL: nullDevice, GIT_CONFIG_SYSTEM: nullDevice };

// NUL bytes make Git treat the content as binary; the shared prefix keeps a
// modified copy similar enough to be detected as a rename.
const binary = (seed: number, size = 4096): Buffer =>
  Buffer.from(Array.from({ length: size }, (_, index) => (index % 7 === 0 ? 0 : (index * seed) % 251)));

describe('pinned PR binary changes (RCL-243)', () => {
  let cwd: string, baseSha: string, headSha: string;
  const git = async (...args: string[]) => (await exec('git', args, { cwd, env })).stdout.trim();
  const nonAscii = 'café.png';
  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'rcl-pinned-binary-'));
    await git('init', '--template=', '-q');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'Test');
    await git('remote', 'add', 'origin', 'git@github.com:o/r.git');
    await writeFile(join(cwd, 'a.ex'), 'old\n');
    await writeFile(join(cwd, 'logo.png'), binary(3));
    await writeFile(join(cwd, 'old.bin'), binary(5));
    await writeFile(join(cwd, 'deleted.bin'), binary(7));
    await writeFile(join(cwd, nonAscii), binary(11));
    await git('add', '.'); await git('commit', '-qm', 'base');
    baseSha = await git('rev-parse', 'HEAD');
    await writeFile(join(cwd, 'a.ex'), 'new\n');
    await writeFile(join(cwd, 'logo.png'), binary(13));
    await writeFile(join(cwd, 'added.png'), binary(17));
    await rm(join(cwd, 'old.bin'));
    await writeFile(join(cwd, 'new.bin'), Buffer.concat([binary(5), Buffer.from([0, 9, 9])]));
    await rm(join(cwd, 'deleted.bin'));
    await writeFile(join(cwd, nonAscii), binary(19));
    await git('add', '.'); await git('commit', '-qm', 'head');
    headSha = await git('rev-parse', 'HEAD');
  });
  afterAll(async () => { await rm(cwd, { recursive: true, force: true }); });

  it('keeps every binary change as a patchless file bound to its full blob id', async () => {
    const diff = await loadPinnedGitDiff({ cwd, owner: 'o', repo: 'r', baseSha, headSha });
    const blob = (sha: string, path: string) => git('rev-parse', `${sha}:${path}`);
    const byName = new Map(diff.files.map(file => [file.filename, file]));
    expect([...byName.keys()].sort()).toEqual(['a.ex', 'added.png', 'deleted.bin', 'logo.png', 'new.bin', nonAscii].sort());
    expect(byName.get('logo.png')).toMatchObject({ status: 'modified', patch: '', binary: true,
      additions: 0, deletions: 0, blobSha: await blob(headSha, 'logo.png') });
    expect(byName.get('added.png')).toMatchObject({ status: 'added', patch: '', binary: true,
      blobSha: await blob(headSha, 'added.png') });
    expect(byName.get('new.bin')).toMatchObject({ status: 'renamed', previousFilename: 'old.bin', patch: '', binary: true,
      blobSha: await blob(headSha, 'new.bin') });
    expect(byName.get('deleted.bin')).toMatchObject({ status: 'deleted', patch: '', binary: true,
      blobSha: await blob(baseSha, 'deleted.bin') });
    expect(byName.get(nonAscii)).toMatchObject({ status: 'modified', patch: '', binary: true,
      blobSha: await blob(headSha, nonAscii) });
  });

  it('leaves out real binaries that a global attributes file marks -diff', async () => {
    const home = await mkdtemp(join(tmpdir(), 'rcl-pinned-binary-home-'));
    const previous = process.env.XDG_CONFIG_HOME;
    await mkdir(join(home, 'git'), { recursive: true });
    await writeFile(join(home, 'git', 'attributes'), '*.png -diff\n');
    process.env.XDG_CONFIG_HOME = home;
    try {
      const diff = await loadPinnedGitDiff({ cwd, owner: 'o', repo: 'r', baseSha, headSha });
      expect(diff.files.find(file => file.filename === 'logo.png')).toMatchObject({ binary: true, patch: '' });
    } finally {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous;
      await rm(home, { recursive: true, force: true });
    }
  });

  it('still reviews the text change next to the binaries', async () => {
    const diff = await loadPinnedGitDiff({ cwd, owner: 'o', repo: 'r', baseSha, headSha });
    const text = diff.files.find(file => file.filename === 'a.ex');
    expect(text).toMatchObject({ patch: '@@ -1 +1 @@\n-old\n+new\n', additions: 1, deletions: 1 });
    expect(text?.binary).toBeUndefined();
    expect(diff.rawDiff).not.toContain('GIT binary patch');
  });
});

describe('pinned binary changes whose content is text (RCL-243)', () => {
  let cwd: string, baseSha: string;
  const git = async (...args: string[]) => (await exec('git', args, { cwd, env })).stdout.trim();
  // One NUL makes Git print a valid UTF-8 source file as binary.
  const textWithNul = Buffer.from('const a = 1; // \0\nrun();\n');
  // A stray invalid byte keeps a NUL-carrying source file from being valid UTF-8.
  const sourceWithInvalidByte = Buffer.concat([textWithNul, Buffer.from([0xff, 0x0a])]);
  const commitHead = async (path: string, content: Buffer, mode = 0o644): Promise<string> => {
    await git('checkout', '-q', '--detach', baseSha);
    await writeFile(join(cwd, path), content);
    await chmod(join(cwd, path), mode);
    await git('add', '.'); await git('commit', '-qm', `head ${path}`);
    return git('rev-parse', 'HEAD');
  };
  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'rcl-pinned-text-binary-'));
    await git('init', '--template=', '-q');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'Test');
    await git('remote', 'add', 'origin', 'git@github.com:o/r.git');
    await writeFile(join(cwd, 'app.cfg'), 'const a = 1;\n');
    await writeFile(join(cwd, 'asset.bin'), binary(3));
    await writeFile(join(cwd, 'data.csv'), 'a,b\n1,2\n');
    await git('add', '.'); await git('commit', '-qm', 'base');
    baseSha = await git('rev-parse', 'HEAD');
  });
  afterAll(async () => { await rm(cwd, { recursive: true, force: true }); });

  it.each([
    { name: 'an added text file with a NUL byte', path: 'added.cfg', content: textWithNul },
    { name: 'a modified text file with a NUL byte', path: 'app.cfg', content: textWithNul },
    { name: 'a binary file replaced by text with a NUL byte', path: 'asset.bin', content: textWithNul },
  ])('refuses $name', async ({ path, content }) => {
    const headSha = await commitHead(path, content);
    await expect(loadPinnedGitDiff({ cwd, owner: 'o', repo: 'r', baseSha, headSha }))
      .rejects.toThrow(`${path} is valid UTF-8 text`);
  });

  it('refuses a source file that is not valid UTF-8', async () => {
    const headSha = await commitHead('bundle.js', sourceWithInvalidByte);
    await expect(loadPinnedGitDiff({ cwd, owner: 'o', repo: 'r', baseSha, headSha }))
      .rejects.toThrow('bundle.js is javascript source');
  });

  it('refuses an executable binary and says how to clear its bit', async () => {
    const headSha = await commitHead('tool.bin', binary(31), 0o755);
    await expect(loadPinnedGitDiff({ cwd, owner: 'o', repo: 'r', baseSha, headSha }))
      .rejects.toThrow('tool.bin is executable (mode 100755); clear its executable bit');
  });

  it('leaves out a text file replaced by binary content', async () => {
    const headSha = await commitHead('data.csv', binary(29));
    const diff = await loadPinnedGitDiff({ cwd, owner: 'o', repo: 'r', baseSha, headSha });
    expect(diff.files).toEqual([expect.objectContaining({ filename: 'data.csv', binary: true, patch: '' })]);
  });
});

describe('pinned renames and mode changes of binaries (RCL-260)', () => {
  let cwd: string, baseSha: string;
  const git = async (...args: string[]) => (await exec('git', args, { cwd, env })).stdout.trim();
  // Each change stages its rename or executable bit in the index, so the
  // outcome does not depend on the filesystem tracking modes.
  const commitHead = async (change: () => Promise<unknown>): Promise<string> => {
    await git('checkout', '-q', '-f', '--detach', baseSha);
    await change();
    await git('commit', '-qm', 'head');
    return git('rev-parse', 'HEAD');
  };
  const load = (headSha: string) => loadPinnedGitDiff({ cwd, owner: 'o', repo: 'r', baseSha, headSha });
  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'rcl-pinned-binary-metadata-'));
    await git('init', '--template=', '-q');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'Test');
    await git('remote', 'add', 'origin', 'git@github.com:o/r.git');
    await writeFile(join(cwd, 'payload.bin'), binary(3));
    await writeFile(join(cwd, 'notes.txt'), 'plain text\n');
    await git('add', '.'); await git('commit', '-qm', 'base');
    baseSha = await git('rev-parse', 'HEAD');
  });
  afterAll(async () => { await rm(cwd, { recursive: true, force: true }); });

  it('refuses a binary renamed to a source path and says to keep a generic name', async () => {
    const headSha = await commitHead(() => git('mv', 'payload.bin', 'run.sh'));
    await expect(load(headSha)).rejects.toThrow('run.sh is shell source that Git prints as binary');
    await expect(load(headSha)).rejects.toThrow('keep the binary under a generic name');
  });

  it.each([
    { name: 'made executable in place', change: () => git('update-index', '--chmod=+x', 'payload.bin'), path: 'payload.bin' },
    { name: 'made executable while renamed to a generic name', path: 'payload.dat',
      change: async () => { await git('mv', 'payload.bin', 'payload.dat'); await git('update-index', '--chmod=+x', 'payload.dat'); } },
  ])('refuses a binary $name', async ({ change, path }) => {
    const headSha = await commitHead(change);
    await expect(load(headSha)).rejects.toThrow(`${path} is executable (mode 100755); clear its executable bit`);
  });

  it.each([
    { name: 'a binary renamed to another generic name', change: () => git('mv', 'payload.bin', 'payload.dat') },
    { name: 'a text file renamed to a source path', change: () => git('mv', 'notes.txt', 'notes.js') },
    { name: 'a text file made executable', change: () => git('update-index', '--chmod=+x', 'notes.txt') },
  ])('passes $name', async ({ change }) => {
    const headSha = await commitHead(change);
    const diff = await load(headSha);
    expect(diff.files).toHaveLength(1);
    expect(diff.files[0]).toMatchObject({ patch: '' });
  });
});

describe('pinned binary block validation (RCL-243)', () => {
  const blob = 'd'.repeat(40);
  const ids = `${'e'.repeat(40)}..${blob}`;

  it.each([
    { name: 'a mode change to executable', raw: `diff --git a/logo.png b/logo.png\nold mode 100644\nnew mode 100755\nindex ${ids}\nBinary files a/logo.png and b/logo.png differ\n` },
    { name: 'an executable modified in place', raw: `diff --git a/logo.png b/logo.png\nindex ${ids} 100755\nBinary files a/logo.png and b/logo.png differ\n` },
    { name: 'an added executable', raw: `diff --git a/logo.png b/logo.png\nnew file mode 100755\nindex ${'0'.repeat(40)}..${blob}\nBinary files /dev/null and b/logo.png differ\n` },
  ])('refuses $name', ({ raw }) => {
    expect(() => parsePinnedPatch(raw)).toThrow('logo.png is executable (mode 100755)');
  });

  it('leaves out the deletion of an executable source-named binary', () => {
    const raw = `diff --git a/run.sh b/run.sh\ndeleted file mode 100755\nindex ${blob}..${'0'.repeat(40)}\nBinary files a/run.sh and /dev/null differ\n`;
    expect(parsePinnedPatch(raw).files).toEqual([expect.objectContaining({ filename: 'run.sh', binary: true })]);
  });

  const header = `diff --git a/logo.png b/logo.png\nindex ${'e'.repeat(40)}..${blob} 100644\n`;

  it.each([
    { name: 'a text hunk after the binary line', raw: `${header}Binary files a/logo.png and b/logo.png differ\n@@ -1 +1 @@\n-old\n+new\n` },
    { name: 'a binary line naming another file', raw: `${header}Binary files a/other.png and b/other.png differ\n` },
    { name: 'two binary lines', raw: `${header}Binary files a/logo.png and b/logo.png differ\nBinary files a/logo.png and b/logo.png differ\n` },
    { name: 'an abbreviated blob id', raw: 'diff --git a/logo.png b/logo.png\nindex eeeeeee..ddddddd 100644\nBinary files a/logo.png and b/logo.png differ\n' },
  ])('refuses $name', ({ raw }) => {
    expect(() => parsePinnedPatch(raw)).toThrow('malformed binary change for logo.png');
  });
});

describe('pinned binary detection ignores .gitattributes (RCL-243)', () => {
  let cwd: string, baseSha: string, headSha: string;
  const git = async (...args: string[]) => (await exec('git', args, { cwd, env })).stdout.trim();
  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'rcl-pinned-attributes-'));
    await git('init', '--template=', '-q');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'Test');
    await git('remote', 'add', 'origin', 'git@github.com:o/r.git');
    await writeFile(join(cwd, 'hidden.ex'), 'old\n');
    await writeFile(join(cwd, 'base-hidden.ex'), 'old\n');
    await writeFile(join(cwd, '.gitattributes'), 'base-hidden.ex -diff\n');
    await git('add', '.'); await git('commit', '-qm', 'base');
    baseSha = await git('rev-parse', 'HEAD');
    // The PR marks its own text change binary; the checkout holds the head.
    await writeFile(join(cwd, '.gitattributes'), 'base-hidden.ex -diff\nhidden.ex binary\n');
    await writeFile(join(cwd, 'hidden.ex'), 'new\n');
    await writeFile(join(cwd, 'base-hidden.ex'), 'new\n');
    await git('add', '.'); await git('commit', '-qm', 'head');
    headSha = await git('rev-parse', 'HEAD');
  });
  afterAll(async () => { await rm(cwd, { recursive: true, force: true }); });

  it('reviews a text change that any .gitattributes marks binary or -diff', async () => {
    const diff = await loadPinnedGitDiff({ cwd, owner: 'o', repo: 'r', baseSha, headSha });
    for (const name of ['hidden.ex', 'base-hidden.ex']) {
      const file = diff.files.find(candidate => candidate.filename === name);
      expect(file).toMatchObject({ patch: '@@ -1 +1 @@\n-old\n+new\n' });
      expect(file?.binary).toBeUndefined();
    }
  });
});

describe('pinned binary detection ignores reader-local Git settings (RCL-243)', () => {
  let cwd: string, baseSha: string, headSha: string, home: string;
  const git = async (...args: string[]) => (await exec('git', args, { cwd, env })).stdout.trim();
  beforeAll(async () => {
    cwd = await mkdtemp(join(tmpdir(), 'rcl-pinned-local-'));
    home = await mkdtemp(join(tmpdir(), 'rcl-pinned-home-'));
    await git('init', '--template=', '-q');
    await git('config', 'user.email', 'test@example.com');
    await git('config', 'user.name', 'Test');
    await git('remote', 'add', 'origin', 'git@github.com:o/r.git');
    await writeFile(join(cwd, 'source.txt'), 'old\n');
    await git('add', '.'); await git('commit', '-qm', 'base');
    baseSha = await git('rev-parse', 'HEAD');
    await writeFile(join(cwd, 'source.txt'), 'new\n');
    await git('add', '.'); await git('commit', '-qm', 'head');
    headSha = await git('rev-parse', 'HEAD');
  });
  afterAll(async () => {
    await rm(cwd, { recursive: true, force: true });
    await rm(home, { recursive: true, force: true });
  });

  it('reviews a text change that a global attributes file marks -diff', async () => {
    const previous = process.env.XDG_CONFIG_HOME;
    await mkdir(join(home, 'git'), { recursive: true });
    await writeFile(join(home, 'git', 'attributes'), '*.txt -diff\n');
    process.env.XDG_CONFIG_HOME = home;
    try {
      const diff = await loadPinnedGitDiff({ cwd, owner: 'o', repo: 'r', baseSha, headSha });
      expect(diff.files[0]).toMatchObject({ filename: 'source.txt', patch: '@@ -1 +1 @@\n-old\n+new\n' });
      expect(diff.files[0]?.binary).toBeUndefined();
    } finally {
      if (previous === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previous;
    }
  });

  it('reviews a text change when core.bigFileThreshold is set below its size', async () => {
    await git('config', 'core.bigFileThreshold', '1');
    try {
      const diff = await loadPinnedGitDiff({ cwd, owner: 'o', repo: 'r', baseSha, headSha });
      expect(diff.files[0]).toMatchObject({ filename: 'source.txt', patch: '@@ -1 +1 @@\n-old\n+new\n' });
      expect(diff.files[0]?.binary).toBeUndefined();
    } finally {
      await git('config', '--unset', 'core.bigFileThreshold');
    }
  });

  it('refuses a patch whose binary classification comes from info/attributes', async () => {
    await mkdir(join(cwd, '.git', 'info'), { recursive: true });
    await writeFile(join(cwd, '.git', 'info', 'attributes'), '*.txt -diff\n');
    try {
      await expect(loadPinnedGitDiff({ cwd, owner: 'o', repo: 'r', baseSha, headSha }))
        .rejects.toThrow('binary classification');
    } finally {
      await rm(join(cwd, '.git', 'info', 'attributes'));
    }
  });
});

describe('metadata-only binary classification (CLI-205)', () => {
  const emptyTree = '4b825dc642cb6eb9a060e54bf8d69288fbee4904';
  const head = 'a'.repeat(40);
  const check = (filename: string) => ({ file: { filename, status: 'renamed', patch: '', additions: 0, deletions: 0 } as FileChange, refusal: `refuse ${filename}` });

  it('refuses a candidate that Git returns no numstat record for', async () => {
    const readGit = async () => '1\t0\trun.sh\0';
    await expect(refuseRunnableMetadataChanges(readGit, emptyTree, head, [check('run.sh'), check('tool.py')]))
      .rejects.toThrow('Pinned PR file tool.py could not be classified as text or binary');
  });

  it('passes candidates that Git classifies as text', async () => {
    const readGit = async () => '1\t0\trun.sh\0' + '2\t0\ttool.py\0';
    await expect(refuseRunnableMetadataChanges(readGit, emptyTree, head, [check('run.sh'), check('tool.py')])).resolves.toBeUndefined();
  });
});
