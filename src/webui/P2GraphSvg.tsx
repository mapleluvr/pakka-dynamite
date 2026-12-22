import type { LocalGraph } from "../artifacts.ts";

const NODE_W = 164;
const NODE_H = 56;
const COL_GAP = 128;
const ROW_GAP = 86;
const PAD_X = 28;
const PAD_Y = 28;

function wrapLabel(text: string, maxChars = 16): string[] {
  const clean = text.trim().replace(/\s+/g, " ");
  if (clean.length <= maxChars) return [clean];
  const first = clean.slice(0, maxChars);
  const rest = clean.slice(maxChars);
  return [first, rest.length > maxChars ? rest.slice(0, maxChars - 1) + "…" : rest];
}

function layoutGraph(graph: LocalGraph) {
  const inDegree = new Map<string, number>();
  const adj = new Map<string, string[]>();
  for (const node of graph.nodes) {
    inDegree.set(node.id, 0);
    adj.set(node.id, []);
  }
  for (const edge of graph.edges) {
    if (edge.from === edge.to) continue;
    adj.get(edge.from)?.push(edge.to);
    inDegree.set(edge.to, (inDegree.get(edge.to) ?? 0) + 1);
  }
  const layer = new Map<string, number>();
  const queue = graph.nodes
    .filter((n) => (inDegree.get(n.id) ?? 0) === 0)
    .map((n) => n.id);
  for (const id of queue) layer.set(id, 0);
  let head = 0;
  while (head < queue.length) {
    const id = queue[head++]!;
    const current = layer.get(id) ?? 0;
    for (const next of adj.get(id) ?? []) {
      const candidate = Math.min(graph.nodes.length - 1, current + 1);
      if ((layer.get(next) ?? -1) < candidate) {
        layer.set(next, candidate);
        if (queue.length < graph.nodes.length * 4) queue.push(next);
      }
    }
  }
  for (const node of graph.nodes) {
    if (!layer.has(node.id)) layer.set(node.id, 0);
  }
  const columns = new Map<number, typeof graph.nodes>();
  for (const node of graph.nodes) {
    const col = layer.get(node.id) ?? 0;
    const list = columns.get(col) ?? [];
    list.push(node);
    columns.set(col, list);
  }
  const colIndices = [...columns.keys()].sort((a, b) => a - b);
  const maxRows = Math.max(1, ...[...columns.values()].map((list) => list.length));
  const width =
    PAD_X * 2 + colIndices.length * NODE_W + Math.max(0, colIndices.length - 1) * COL_GAP;
  const height =
    PAD_Y * 2 + maxRows * NODE_H + Math.max(0, maxRows - 1) * ROW_GAP;
  const pos = new Map<string, { x: number; y: number }>();
  colIndices.forEach((col, ci) => {
    const list = columns.get(col) ?? [];
    const colHeight = list.length * NODE_H + Math.max(0, list.length - 1) * ROW_GAP;
    const startY = (height - colHeight) / 2;
    list.forEach((node, ri) => {
      pos.set(node.id, {
        x: PAD_X + ci * (NODE_W + COL_GAP),
        y: startY + ri * (NODE_H + ROW_GAP),
      });
    });
  });
  return { pos, width, height };
}

/** Auto-laid-out SVG view of a local P2 graph with dedicated clearance for edge labels. */
export function P2GraphSvg({
  graph,
  selectedNodeId,
  onSelectNode,
}: {
  graph: LocalGraph;
  selectedNodeId: string | null;
  onSelectNode: (node: LocalGraph["nodes"][number]) => void;
}) {
  const { pos, width, height } = layoutGraph(graph);
  const markerId = `dyn-arrow-${graph.id.replace(/[^a-zA-Z0-9_-]/g, "_")}`;
  return (
    <div className="dyn-graph-scroll">
      <svg
        className="dyn-graph-svg"
        viewBox={`0 0 ${width} ${height}`}
        style={{ minWidth: `${Math.min(width, 480)}px` }}
        role="img"
        aria-label={`P2 局部图：${graph.title}`}
      >
        <defs>
          <marker
            id={markerId}
            viewBox="0 0 10 10"
            refX="8.5"
            refY="5"
            markerWidth="6"
            markerHeight="6"
            orient="auto-start-reverse"
          >
            <path d="M 0 1.5 L 9 5 L 0 8.5 z" fill="var(--dyn-line-strong)" />
          </marker>
        </defs>

        {graph.edges.map((edge, idx) => {
          const from = pos.get(edge.from);
          const to = pos.get(edge.to);
          if (!from || !to) return null;
          const sameCol = Math.abs(from.x - to.x) < 4;
          const forward = to.x > from.x;
          const x1 = sameCol ? from.x + NODE_W / 2 : forward ? from.x + NODE_W : from.x;
          const y1 = sameCol
            ? to.y > from.y
              ? from.y + NODE_H
              : from.y
            : from.y + NODE_H / 2;
          const x2 = sameCol ? to.x + NODE_W / 2 : forward ? to.x - 4 : to.x + NODE_W + 4;
          const y2 = sameCol
            ? to.y > from.y
              ? to.y - 4
              : to.y + NODE_H + 4
            : to.y + NODE_H / 2;
          const midX = (x1 + x2) / 2;
          const midY = (y1 + y2) / 2 + (forward ? -10 : 12);
          const d = sameCol
            ? `M ${x1} ${y1} L ${x2} ${y2}`
            : `M ${x1} ${y1} C ${(x1 + midX) / 2} ${y1}, ${(midX + x2) / 2} ${y2}, ${x2} ${y2}`;
          const tag =
            edge.label.length > 14 ? edge.label.slice(0, 13) + "…" : edge.label;
          const pillW = Math.min(COL_GAP - 16, Math.max(44, tag.length * 9 + 14));
          return (
            <g key={`${edge.from}-${edge.to}-${idx}`}>
              <path
                d={d}
                fill="none"
                stroke="var(--dyn-line-strong)"
                strokeWidth="1.4"
                markerEnd={`url(#${markerId})`}
              />
              {tag && (
                <g transform={`translate(${midX}, ${midY})`}>
                  <rect
                    x={-pillW / 2}
                    y={-10}
                    width={pillW}
                    height={20}
                    rx={6}
                    fill="var(--dyn-surface)"
                    stroke="var(--dyn-hairline)"
                    strokeWidth="1"
                  />
                  <text
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize="10.5"
                    fill="var(--dyn-sub)"
                  >
                    {tag}
                  </text>
                </g>
              )}
            </g>
          );
        })}

        {graph.nodes.map((node) => {
          const pt = pos.get(node.id);
          if (!pt) return null;
          const lines = wrapLabel(node.label);
          const selected = selectedNodeId === node.id;
          return (
            <g
              key={node.id}
              transform={`translate(${pt.x}, ${pt.y})`}
              role="button"
              tabIndex={0}
              aria-label={`节点 ${node.label}（引用 ${node.sourceEntryIds.length} 条）`}
              style={{ cursor: "pointer" }}
              onClick={() => onSelectNode(node)}
              onKeyDown={(event) => {
                if (event.key === "Enter" || event.key === " ") {
                  event.preventDefault();
                  onSelectNode(node);
                }
              }}
            >
              <rect
                width={NODE_W}
                height={NODE_H}
                rx={10}
                fill={selected ? "var(--dyn-subtle)" : "var(--dyn-surface)"}
                stroke={selected ? "var(--dyn-accent-text)" : "var(--dyn-line-strong)"}
                strokeWidth={selected ? "2" : "1.2"}
              />
              {lines.length === 1 ? (
                <text
                  x={NODE_W / 2}
                  y={NODE_H / 2}
                  textAnchor="middle"
                  dominantBaseline="central"
                  fontSize="12"
                  fontWeight="600"
                  fill="var(--dyn-text)"
                >
                  {lines[0]}
                </text>
              ) : (
                <>
                  <text
                    x={NODE_W / 2}
                    y={NODE_H / 2 - 8}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize="11.5"
                    fontWeight="600"
                    fill="var(--dyn-text)"
                  >
                    {lines[0]}
                  </text>
                  <text
                    x={NODE_W / 2}
                    y={NODE_H / 2 + 9}
                    textAnchor="middle"
                    dominantBaseline="central"
                    fontSize="11"
                    fill="var(--dyn-sub)"
                  >
                    {lines[1]}
                  </text>
                </>
              )}
            </g>
          );
        })}
      </svg>
    </div>
  );
}
