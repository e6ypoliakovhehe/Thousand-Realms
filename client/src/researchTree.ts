import { RESEARCH_IDS } from '../../shared/src/balance/types.ts';
import type { Balance, ResearchBranch, ResearchId } from '../../shared/src/balance/types.ts';

/**
 * Where the academy's tree draws its nodes (Р-143): one tab, columns left to right, rows top to bottom,
 * as the balance table places them. A line goes from what a research requires to the research itself.
 * Pure geometry, so the screen only paints it and a test can check that nothing overlaps.
 */

export const NODE_W = 128;
export const NODE_H = 62;
/** Gaps between nodes: the horizontal one holds the bends of the lines. */
export const GAP_X = 40;
export const GAP_Y = 12;
/** Room round the tree, so the first and last nodes do not touch the screen's edges. */
export const PAD = 10;

export interface TreeNode {
  id: ResearchId;
  x: number;
  y: number;
}

export interface TreeEdge {
  from: ResearchId;
  to: ResearchId;
  /** The level `from` must reach. */
  level: number;
  /** SVG path: out of the right side of `from`, into the left side of `to`, bending in the gap before `to`. */
  d: string;
}

export interface TreeLayout {
  nodes: TreeNode[];
  edges: TreeEdge[];
  width: number;
  height: number;
}

export function researchTree(balance: Balance, branch: ResearchBranch): TreeLayout {
  const nodes: TreeNode[] = [];
  const at = new Map<ResearchId, TreeNode>();
  for (const id of RESEARCH_IDS) {
    const def = balance.research[id];
    if (def.branch !== branch) continue;
    const node = { id, x: PAD + def.tree.col * (NODE_W + GAP_X), y: PAD + def.tree.row * (NODE_H + GAP_Y) };
    nodes.push(node);
    at.set(id, node);
  }
  const edges: TreeEdge[] = [];
  for (const node of nodes) {
    for (const req of balance.research[node.id].requires ?? []) {
      const from = at.get(req.research);
      if (!from) continue;
      const x1 = from.x + NODE_W;
      const y1 = from.y + NODE_H / 2;
      const x2 = node.x;
      const y2 = node.y + NODE_H / 2;
      // The line runs along the row of `from` and turns in the gap right before `to` (a test keeps it off other nodes).
      const bend = x2 - GAP_X / 2;
      const d = y1 === y2 ? `M${x1} ${y1}H${x2}` : `M${x1} ${y1}H${bend}V${y2}H${x2}`;
      edges.push({ from: req.research, to: node.id, level: req.level, d });
    }
  }
  const width = Math.max(0, ...nodes.map((n) => n.x + NODE_W)) + PAD;
  const height = Math.max(0, ...nodes.map((n) => n.y + NODE_H)) + PAD;
  return { nodes, edges, width, height };
}
