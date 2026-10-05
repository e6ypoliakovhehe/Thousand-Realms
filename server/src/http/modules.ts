import { posix } from 'node:path';

/**
 * The client is served as it is written, one module per file, with no build step. A phone far
 * from the server would then ask for the modules one level of imports at a time, and ask again
 * for each of them every time the game opens. So on a real server the page is pinned to its
 * release: the page lists every module it will need (`modulepreload`, all asked at once), each
 * module names its imports with the release in the address, and a module asked for with the
 * current release never changes, so the browser keeps it for good. A new release is a new
 * address: nothing old is ever used by a new page.
 */

/** The query parameter that pins a module to a release. */
export const RELEASE_PARAM = 'r';

/** A relative module specifier in an import or export of plain JavaScript. */
const SPECIFIER = /(\bfrom\s*|\bimport\s*\(?\s*)(['"])(\.{1,2}\/[^'"\n]+?\.ts)\2/g;

/** The absolute addresses of the modules `code` (at `modulePath`) imports, in order. */
export function importsOf(code: string, modulePath: string): string[] {
  const found: string[] = [];
  for (const match of code.matchAll(SPECIFIER)) found.push(posix.join(posix.dirname(modulePath), match[3]!));
  return found;
}

/** The module with every relative import turned into an absolute address pinned to `release`. */
export function pinImports(code: string, modulePath: string, release: string): string {
  return code.replace(SPECIFIER, (_all, lead: string, quote: string, spec: string) => {
    const target = posix.join(posix.dirname(modulePath), spec);
    return `${lead}${quote}${target}?${RELEASE_PARAM}=${release}${quote}`;
  });
}

/** Every module reachable from `entry`, the entry first. `read` gives a module's code, or null. */
export async function moduleGraph(entry: string, read: (path: string) => Promise<string | null>): Promise<string[]> {
  const seen = new Set<string>([entry]);
  const order: string[] = [];
  const queue = [entry];
  while (queue.length > 0) {
    const path = queue.shift()!;
    const code = await read(path);
    if (code === null) continue;
    order.push(path);
    for (const next of importsOf(code, path)) {
      if (seen.has(next)) continue;
      seen.add(next);
      queue.push(next);
    }
  }
  return order;
}

/**
 * The page with its entry module pinned to `release` and every module it needs listed for the
 * browser to fetch at once. A page whose script tag is not found is left as it is.
 */
export function pinPage(html: string, entry: string, modules: readonly string[], release: string): string {
  const tag = `<script type="module" src="${entry}"></script>`;
  if (!html.includes(tag)) return html;
  const pinned = (path: string): string => `${path}?${RELEASE_PARAM}=${release}`;
  const preload = modules.map((path) => `<link rel="modulepreload" href="${pinned(path)}" />`).join('\n    ');
  return html
    .replace('</head>', `    ${preload}\n  </head>`)
    .replace(tag, `<script type="module" src="${pinned(entry)}"></script>`);
}
