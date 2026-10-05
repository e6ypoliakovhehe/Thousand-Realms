import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import * as nodeModule from 'node:module';
import { extname, join, normalize, sep } from 'node:path';

/**
 * Serves the client during development with no build step:
 * .ts files are sent to the browser with their types stripped by Node itself.
 * Only the listed folders are reachable.
 */

const stripTypes = (
  nodeModule as unknown as { stripTypeScriptTypes?: (code: string, options?: { mode?: 'strip' }) => string }
).stripTypeScriptTypes;

const CONTENT_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ts': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

export interface StaticFile {
  body: Buffer | string;
  contentType: string;
  /** Names this exact content: a browser that already has it is told so instead of getting it again. */
  etag: string;
  /** The body packed with gzip, made on the first request that can take it. */
  gzip?: Buffer;
}

interface CacheEntry {
  mtimeMs: number;
  file: StaticFile;
}

export interface StaticServer {
  /** Returns the file for a URL path, or null when it is outside the allowed folders or missing. */
  resolve(urlPath: string): Promise<StaticFile | null>;
}

/**
 * @param rootDir project root
 * @param allowedDirs top-level folders that may be served, e.g. ['client', 'shared']
 */
export function createStaticServer(rootDir: string, allowedDirs: readonly string[]): StaticServer {
  const cache = new Map<string, CacheEntry>();

  return {
    async resolve(urlPath: string): Promise<StaticFile | null> {
      let decoded: string;
      try {
        decoded = decodeURIComponent(urlPath);
      } catch {
        return null;
      }
      if (decoded.includes('\0')) return null;
      const relative = normalize(decoded).replace(/^[/\\]+/, '');
      // A file path never ends with a separator; Windows would silently drop it.
      if (/[/\\]$/.test(relative)) return null;
      const top = relative.split(sep)[0] ?? '';
      if (!allowedDirs.includes(top) || relative.split(sep).includes('..')) return null;
      // Tests are never sent to the browser. Lower case: Windows file names ignore case.
      if (relative.toLowerCase().endsWith('.test.ts')) return null;

      const ext = extname(relative);
      const contentType = CONTENT_TYPES[ext];
      if (!contentType) return null;

      const fullPath = join(rootDir, relative);
      let mtimeMs: number;
      try {
        const info = await stat(fullPath);
        if (!info.isFile()) return null;
        mtimeMs = info.mtimeMs;
      } catch {
        return null;
      }

      const cached = cache.get(fullPath);
      if (cached && cached.mtimeMs === mtimeMs) return cached.file;

      let body: Buffer | string = await readFile(fullPath);
      if (ext === '.ts') {
        if (!stripTypes) throw new Error('Node 22.13 or newer is required to serve TypeScript to the browser');
        body = stripTypes(body.toString('utf8'), { mode: 'strip' });
      }
      const etag = `"${createHash('sha256').update(body).digest('base64url').slice(0, 22)}"`;
      const file: StaticFile = { body, contentType, etag };
      cache.set(fullPath, { mtimeMs, file });
      return file;
    },
  };
}
