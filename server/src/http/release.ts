import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * Names the release the server runs: the client files and the rules it serves. Every answer of the
 * API carries it; a page loaded from an older release sees the name change after an update and
 * reloads itself, so nobody plays an old client against a new server (decision Р-069).
 */
export function releaseId(rootDir: string, dirs: readonly string[], extra = ''): string {
  const hash = createHash('sha256');
  const files: string[] = [];
  const walk = (dir: string): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && !entry.name.endsWith('.test.ts')) files.push(path);
    }
  };
  for (const dir of dirs) walk(join(rootDir, dir));
  // The same files give the same name on any computer, whatever order the disk lists them in.
  for (const path of files.map((p) => relative(rootDir, p).split(sep).join('/')).sort()) {
    hash.update(path).update('\0').update(readFileSync(join(rootDir, path))).update('\0');
  }
  return hash.update(extra).digest('hex').slice(0, 12);
}
