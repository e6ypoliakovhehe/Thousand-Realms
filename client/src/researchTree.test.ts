import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadBalance } from '../../server/src/loadBalance.ts';
import { RESEARCH_BRANCHES, RESEARCH_IDS } from '../../shared/src/balance/types.ts';
import { NODE_H, NODE_W, researchTree } from './researchTree.ts';

const balance = loadBalance();

test('every research has a node in its own tab, and nodes never overlap', () => {
  const seen = new Set<string>();
  for (const branch of RESEARCH_BRANCHES) {
    const layout = researchTree(balance, branch);
    for (const a of layout.nodes) {
      seen.add(a.id);
      assert.equal(balance.research[a.id].branch, branch);
      assert.ok(a.x + NODE_W <= layout.width && a.y + NODE_H <= layout.height, `${a.id} is outside the tree`);
      for (const b of layout.nodes) {
        if (a === b) continue;
        const apart = a.x + NODE_W <= b.x || b.x + NODE_W <= a.x || a.y + NODE_H <= b.y || b.y + NODE_H <= a.y;
        assert.ok(apart, `${a.id} overlaps ${b.id}`);
      }
    }
  }
  assert.deepEqual([...seen].sort(), [...RESEARCH_IDS].sort());
});

test('a line goes from every requirement, and never runs under a node it does not join', () => {
  for (const branch of RESEARCH_BRANCHES) {
    const layout = researchTree(balance, branch);
    const wanted = layout.nodes.flatMap((node) => (balance.research[node.id].requires ?? []).map((req) => `${req.research}>${node.id}`));
    assert.deepEqual(layout.edges.map((edge) => `${edge.from}>${edge.to}`).sort(), wanted.sort());
    for (const edge of layout.edges) {
      // The path is made of straight runs: walk them and check each against every other node.
      const points: [number, number][] = [];
      let x = 0;
      let y = 0;
      for (const [, cmd, value] of edge.d.matchAll(/([MHV])([\d.]+(?: [\d.]+)?)/g)) {
        const [a, b] = value!.split(' ').map(Number);
        if (cmd === 'M') [x, y] = [a!, b!];
        else if (cmd === 'H') x = a!;
        else y = a!;
        points.push([x, y]);
      }
      for (const node of layout.nodes) {
        if (node.id === edge.from || node.id === edge.to) continue;
        for (let i = 1; i < points.length; i++) {
          const [x1, y1] = points[i - 1]!;
          const [x2, y2] = points[i]!;
          const crosses =
            Math.max(x1, x2) > node.x && Math.min(x1, x2) < node.x + NODE_W && Math.max(y1, y2) >= node.y && Math.min(y1, y2) <= node.y + NODE_H;
          assert.ok(!crosses, `the line ${edge.from} → ${edge.to} runs under ${node.id}`);
        }
      }
    }
  }
});
