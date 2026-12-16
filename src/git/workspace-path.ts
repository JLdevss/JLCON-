import fs from 'node:fs';
import path from 'node:path';

function invalidPath(): never {
  throw Object.assign(new Error('Caminho não permitido na cópia de trabalho.'), { status: 400 });
}

/** Validate both slash conventions before writing, including Windows device names,
 * alternate streams, junctions and existing files linked to another location. */
export function workspaceFile(root: string, relative: string): string {
  if (typeof relative !== 'string' || !relative || path.win32.isAbsolute(relative) || path.posix.isAbsolute(relative)) invalidPath();
  const parts = relative.split(/[\\/]/);
  const base = path.resolve(root);
  if (fs.lstatSync(base, { throwIfNoEntry: false })?.isSymbolicLink()) invalidPath();
  let current = base;
  for (const [index, part] of parts.entries()) {
    if (part === '.' && index < parts.length - 1) continue;
    if (!part || /[. ]$|[\x00-\x1f<>:"|?*]/.test(part) || /^(?:\.git|git~1)$/i.test(part) ||
        /^(?:aux|con|nul|prn|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i.test(part)) invalidPath();
    current = path.join(current, part);
    const existing = fs.lstatSync(current, { throwIfNoEntry: false });
    if (existing && (existing.isSymbolicLink() || (index < parts.length - 1
      ? !existing.isDirectory() : !existing.isFile() || existing.nlink > 1))) invalidPath();
  }
  return current;
}
