const GIT_PATH_ESCAPES = new Map([[7, '\\a'], [8, '\\b'], [9, '\\t'], [10, '\\n'], [11, '\\v'], [12, '\\f'], [13, '\\r'], [34, '\\"'], [92, '\\\\']]);

/** Git C-quotes a path containing control characters, quotes, backslashes or (core.quotepath) non-ASCII bytes. */
function quoteGitPath(path: string, quotePath: boolean): string {
  const bytes = Buffer.from(path, 'utf8');
  const needsQuote = (byte: number): boolean => byte < 0x20 || byte === 0x22 || byte === 0x5c || byte === 0x7f || (quotePath && byte >= 0x80);
  if (!bytes.some(needsQuote)) return path;
  let out = '"';
  // Bytes Git leaves literal (non-ASCII under core.quotepath=false) are UTF-8
  // text, so decode each run instead of mapping bytes to characters.
  let literal: number[] = [];
  const flush = (): void => { out += Buffer.from(literal).toString('utf8'); literal = []; };
  for (const byte of bytes) {
    const escape = GIT_PATH_ESCAPES.get(byte) ?? (needsQuote(byte) ? `\\${byte.toString(8).padStart(3, '0')}` : undefined);
    if (escape === undefined) { literal.push(byte); continue; }
    flush();
    out += escape;
  }
  flush();
  return `${out}"`;
}

/** Every spelling Git may print a path in, under either core.quotepath setting. */
export function gitPathForms(path: string): string[] {
  return [...new Set([quoteGitPath(path, true), quoteGitPath(path, false)])];
}

/** Every `Binary files … differ` line Git may print for this change. */
export function binaryChangeLines(file: { filename: string; previousFilename?: string | undefined; status: string }): string[] {
  const added = file.status === 'added', removed = file.status === 'removed' || file.status === 'deleted';
  const oldPaths = added ? ['/dev/null'] : gitPathForms(`a/${file.previousFilename ?? file.filename}`);
  const newPaths = removed ? ['/dev/null'] : gitPathForms(`b/${file.filename}`);
  return oldPaths.flatMap(old => newPaths.map(next => `Binary files ${old} and ${next} differ`));
}
