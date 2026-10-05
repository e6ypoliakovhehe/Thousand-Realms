import assert from 'node:assert/strict';
import { test } from 'node:test';
import { importsOf, moduleGraph, pinImports, pinPage } from './modules.ts';

const CODE = `import { a } from './a.ts';
import { b } from "../shared/b.ts";
export { c } from './sub/c.ts';
import './side.ts';
const lazy = import('./lazy.ts');
import { d } from 'node:fs';
const text = 'from somewhere';
`;

test('relative imports are found and pinned to the release, nothing else is touched', () => {
  assert.deepEqual(importsOf(CODE, '/client/src/main.ts'), [
    '/client/src/a.ts',
    '/client/shared/b.ts',
    '/client/src/sub/c.ts',
    '/client/src/side.ts',
    '/client/src/lazy.ts',
  ]);
  const pinned = pinImports(CODE, '/client/src/main.ts', 'abc123');
  assert.match(pinned, /from '\/client\/src\/a\.ts\?r=abc123'/);
  assert.match(pinned, /from "\/client\/shared\/b\.ts\?r=abc123"/);
  assert.match(pinned, /import '\/client\/src\/side\.ts\?r=abc123'/);
  assert.match(pinned, /import\('\/client\/src\/lazy\.ts\?r=abc123'\)/);
  assert.match(pinned, /from 'node:fs'/);
  assert.match(pinned, /'from somewhere'/);
});

test('the graph holds every module once, cycles and missing files included', async () => {
  const files: Record<string, string> = {
    '/c/main.ts': "import './a.ts'; import './b.ts';",
    '/c/a.ts': "import './b.ts'; import './gone.ts';",
    '/c/b.ts': "import './a.ts';",
  };
  assert.deepEqual(await moduleGraph('/c/main.ts', async (path) => files[path] ?? null), ['/c/main.ts', '/c/a.ts', '/c/b.ts']);
});

test('the page asks for every module at once and starts from the pinned entry', () => {
  const html = '<html><head>\n  </head><body><script type="module" src="/c/main.ts"></script></body></html>';
  const page = pinPage(html, '/c/main.ts', ['/c/main.ts', '/c/a.ts'], 'r1');
  assert.match(page, /<link rel="modulepreload" href="\/c\/main\.ts\?r=r1" \/>/);
  assert.match(page, /<link rel="modulepreload" href="\/c\/a\.ts\?r=r1" \/>\n  <\/head>/);
  assert.match(page, /<script type="module" src="\/c\/main\.ts\?r=r1"><\/script>/);
  assert.equal(pinPage('<p>', '/c/main.ts', [], 'r1'), '<p>');
});
