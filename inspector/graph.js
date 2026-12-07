const KINDS = ["session", "takeaway", "entry"];
const NODE_LIMIT = 24;
const EDGE_LIMIT = 32;
const WIDTH = 1040;
const CARD = 218;
const SVG = "http://www.w3.org/2000/svg";
const key = ({ kind, id }) => JSON.stringify([kind, String(id)]);
const name = (node) => node.label || String(node.id);
let nextGraph = 0;

export function kindName(kind) {
  return (
    { session: "Source", entry: "Part", takeaway: "Insight" }[kind] ?? kind
  );
}

export function readableName(name) {
  const words = name
    .toLowerCase()
    .replaceAll("_", " ")
    .replace(/\bentry\b/g, "part")
    .replace(/\bentries\b/g, "parts")
    .replace(/\btakeaways?\b/g, (word) =>
      word === "takeaways" ? "insights" : "insight",
    );
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const styles = `
.weft-graph { color-scheme: dark; color: #f1f5f9; background: #101723; border: 1px solid #364457; border-radius: 1rem; overflow: hidden; min-width: 0; font: 14px/1.5 var(--sans, system-ui, sans-serif); }
.weft-graph *, .weft-graph *::before { box-sizing: border-box; }
.weft-graph .wg-head, .weft-graph .wg-index { padding: 1rem; }
.weft-graph .wg-head { display:grid; grid-template-columns:minmax(0,1fr) auto; gap:.35rem .8rem; align-items:center; background:linear-gradient(115deg,#1c2b38,#101723); }
.weft-graph .wg-head h3, .weft-graph .wg-head p { color: inherit; margin: 0; grid-column:1/-1; }
.weft-graph .wg-head h3 { font:550 .76rem/1.5 var(--sans); letter-spacing:.065em; text-transform:uppercase; }
.weft-graph .wg-head button { text-decoration:none; border:1px solid #526274; border-radius:.45rem; padding:.25rem .65rem; font-size:.8rem; white-space:nowrap; }
@media(max-width:36rem) { .weft-graph .wg-head { grid-template-columns:1fr; } .weft-graph .wg-head button { justify-self:start; } }
.weft-graph .wg-head p { color: #c1ccdb; overflow-wrap: anywhere; }
.weft-graph .wg-legend { display: flex; flex-wrap: wrap; gap: .4rem 1rem; margin-top: .6rem; }
.weft-graph [data-kind=session] { --accent: #72ebda; }
.weft-graph [data-kind=takeaway] { --accent: #f7ce79; }
.weft-graph [data-kind=entry] { --accent: #cbb5ff; }
.weft-graph .wg-kind { color: var(--accent); font-size: .75rem; font-weight: 700; letter-spacing: .085em; text-transform: uppercase; }
.weft-graph .wg-kind::before { content: '◆ '; }
.weft-graph .wg-window { max-height: 32rem; overflow: auto; border-block: 1px solid #364457; background: radial-gradient(circle, #334155 1px, transparent 1.25px) 0 0 / 16px 16px #0a101b; }
.weft-graph .wg-canvas { position: relative; margin-inline: auto; }
.weft-graph .wg-canvas > svg { position: absolute; inset: 0; pointer-events: none; }
.weft-graph .wg-card { position: absolute; background: #151f30; border: 1px solid #4b5b70; border-left: 3px solid var(--accent); border-radius: .65rem; padding: .45rem .65rem; box-shadow: 0 3px 10px #0007; }
.weft-graph .wg-card[data-focus] { outline: 2px solid var(--accent); outline-offset: 2px; }
.weft-graph a, .weft-graph button { color: #f1f5f9; font: inherit; text-decoration: underline; text-underline-offset: .18em; }
.weft-graph button { border: 0; background: none; cursor: pointer; text-align: start; padding: 0; }
.weft-graph .wg-name { display: block; width: 100%; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; font-weight: 650; }
.weft-graph :focus-visible { outline: 2px solid #fff; outline-offset: 2px; }
.weft-graph .wg-index + .wg-index { border-top: 1px solid #364457; }
.weft-graph summary { cursor: pointer; width: fit-content; font-weight: 650; }
.weft-graph .wg-index li { margin-block: .42rem; overflow-wrap: anywhere; }
.weft-graph .wg-index ol, .weft-graph .wg-index ul { margin-bottom: 0; padding-inline-start: 1.6rem; }
.weft-graph .wg-relation { color: #f7ce79; }
`;

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function svg(tag, attrs) {
  const node = document.createElementNS(SVG, tag);
  for (const [attr, value] of Object.entries(attrs))
    node.setAttribute(attr, value);
  return node;
}

function link(route, id, text) {
  const a = el("a", text);
  a.href = `#${new URLSearchParams({ [route]: id })}`;
  return a;
}

function nodeAction(node, onEvidence) {
  if (node.kind !== "entry") {
    return link(
      node.kind === "session" ? "session" : "graph",
      node.id,
      name(node),
    );
  }
  const button = el("button", name(node));
  button.type = "button";
  button.addEventListener("click", () => onEvidence(node.id));
  return button;
}

function index(title, list) {
  const details = el("details", null, "wg-index");
  details.append(el("summary", title), list);
  return details;
}

function layout(nodes, edges, focus) {
  const outgoing = new Set();
  const incoming = new Set();
  for (const { source, target } of edges) {
    if (key(source) === focus) outgoing.add(key(target));
    if (key(target) === focus) incoming.add(key(source));
  }
  const ranked = [...nodes].sort((a, b) => priority(a) - priority(b));
  const columns = [[], [], []];
  for (const node of ranked.slice(0, NODE_LIMIT)) {
    const id = key(node);
    const column =
      id === focus
        ? 1
        : outgoing.has(id)
          ? 2
          : incoming.has(id)
            ? 0
            : KINDS.indexOf(node.kind);
    columns[column].push(node);
  }
  const positions = new Map();
  columns.forEach((column, i) => {
    column.forEach((node, row) => {
      positions.set(key(node), { x: 48 + 344 * i, y: 78 + 142 * row });
    });
  });
  return {
    positions,
    shown: ranked.slice(0, NODE_LIMIT),
    height: Math.max(...columns.map(({ length }) => length)) * 142 + 54,
  };

  function priority(node) {
    const id = key(node);
    return id === focus ? 0 : outgoing.has(id) || incoming.has(id) ? 1 : 2;
  }
}

function edgeGeometry(a, b, slot) {
  const ay = a.y + 42;
  const by = b.y + 42;
  if (a === b) {
    const x = a.x + CARD / 2;
    const lift = 37 + Math.min(slot, 4) * 7;
    return [
      `M ${x - 60} ${a.y} C ${x - 75} ${a.y - lift} ${x + 75} ${a.y - lift} ${x + 60} ${a.y - 4}`,
      x,
      a.y - lift * 0.75,
    ];
  }
  const offset = slot * 17;
  if (a.x === b.x) {
    const x = a.x + CARD;
    const bend = x + Math.min(70, 48 + offset);
    return [
      `M ${x} ${ay} C ${bend} ${ay} ${bend} ${by} ${x + 4} ${by}`,
      x + (bend - x) * 0.75,
      (ay + by) / 2,
    ];
  }
  const right = b.x > a.x;
  const start = a.x + (right ? CARD : 0);
  const end = b.x + (right ? -4 : CARD + 4);
  const middle = (start + end) / 2;
  const detour =
    Math.abs(a.x - b.x) > 400 ? (right ? -115 : 115) : right ? -24 : 24;
  const curve = detour + (right ? -offset : offset);
  return [
    `M ${start} ${ay} C ${middle} ${ay + curve} ${middle} ${by + curve} ${end} ${by}`,
    middle,
    (ay + by) / 2 + 0.75 * curve,
  ];
}

function drawEdges(edges, positions, width, height, markerId) {
  const picture = svg("svg", {
    width: "100%",
    height,
    viewBox: `0 0 ${width} ${height}`,
    preserveAspectRatio: "none",
    "aria-hidden": "true",
  });
  const defs = svg("defs", {});
  const marker = svg("marker", {
    id: markerId,
    viewBox: "0 0 8 8",
    refX: 8,
    refY: 4,
    markerWidth: 6,
    markerHeight: 6,
    orient: "auto",
  });
  marker.append(svg("path", { d: "M0 0 L8 4 L0 8 Z", fill: "#aabdd3" }));
  defs.append(marker);
  picture.append(defs);
  const labels = svg("g", {
    "text-anchor": "middle",
    fill: "#e2e8f0",
    "font-size": 11,
    "paint-order": "stroke",
    stroke: "#0a101b",
    "stroke-width": 5,
    "stroke-linejoin": "round",
  });
  const slots = new Map();
  for (const { source, target, relation } of edges) {
    const pair = JSON.stringify([key(source), key(target)]);
    const slot = slots.get(pair) ?? 0;
    slots.set(pair, slot + 1);
    const [d, x, y] = edgeGeometry(
      positions.get(key(source)),
      positions.get(key(target)),
      Math.min(slot, 4),
    );
    picture.append(
      svg("path", {
        d,
        fill: "none",
        stroke: "#8399b4",
        "stroke-width": 1.35,
        "marker-end": `url(#${markerId})`,
      }),
    );
    const label = svg("text", {
      x,
      y: Math.max(18, Math.min(y - 4, height - 12)),
    });
    const caption = readableName(relation);
    const letters = [...caption];
    label.textContent =
      letters.length > 20 ? `${letters.slice(0, 19).join("")}…` : caption;
    labels.append(label);
  }
  picture.append(labels);
  return picture;
}

export function renderGraph(graph, focusId, onEvidence) {
  const { nodes, edges, truncated } = graph;
  const markerId = `weft-graph-arrow-${++nextGraph}`;
  const focus = nodes.find(
    (node) => node.kind === "takeaway" && node.id === focusId,
  );
  const focusKey = focus ? key(focus) : null;
  const { positions, shown, height } = layout(nodes, edges, focusKey);
  const visibleEdges = edges
    .filter(
      ({ source, target }) =>
        positions.has(key(source)) && positions.has(key(target)),
    )
    .slice(0, EDGE_LIMIT);
  const result = el("section", null, "weft-graph");
  result.setAttribute("aria-label", "Relationship graph");
  result.append(el("style", styles));
  const header = el("header", null, "wg-head");
  header.append(el("h3", "One-hop neighborhood"));
  const counts = `${nodes.length} ${nodes.length === 1 ? "node" : "nodes"} · ${edges.length} ${edges.length === 1 ? "relationship" : "relationships"}`;
  header.append(el("p", focus ? `${counts} · Focus: ${name(focus)}` : counts));
  if (truncated)
    header.append(el("p", "This neighborhood was limited by the data source."));
  if (!nodes.length) header.append(el("p", "No nodes to display."));
  else if (!edges.length)
    header.append(el("p", "No relationships in this neighborhood."));
  if (shown.length !== nodes.length || visibleEdges.length !== edges.length) {
    header.append(
      el(
        "p",
        `Canvas shows ${shown.length} nodes and ${visibleEdges.length} relationships. See the lists below for omitted items.`,
      ),
    );
  }
  if (nodes.length) {
    header.append(
      el(
        "p",
        "Follow an insight to explore, or select a part to read the cited text.",
      ),
    );
    const legend = el("div", null, "wg-legend");
    for (const kind of KINDS) {
      const badge = el("span", kindName(kind), "wg-kind");
      badge.dataset.kind = kind;
      legend.append(badge);
    }
    header.append(legend);
  }
  result.append(header);
  if (nodes.length) {
    const viewport = el("div", null, "wg-window");
    viewport.tabIndex = 0;
    viewport.setAttribute("role", "region");
    viewport.setAttribute("aria-label", "Scrollable graph canvas");
    const canvas = el("div", null, "wg-canvas");
    canvas.style.width = `clamp(780px, 100%, ${WIDTH}px)`;
    canvas.style.height = `${height}px`;
    canvas.append(drawEdges(visibleEdges, positions, WIDTH, height, markerId));
    if (focus) {
      const locate = el("button", "Center focus");
      locate.type = "button";
      function centerFocus() {
        const { x, y } = positions.get(focusKey);
        viewport.scrollTo(
          ((x + CARD / 2) * canvas.clientWidth) / WIDTH -
            viewport.clientWidth / 2,
          y - 64,
        );
      }
      requestAnimationFrame(centerFocus);
      locate.addEventListener("click", () => {
        centerFocus();
        canvas
          .querySelector("[data-focus] .wg-name")
          .focus({ preventScroll: true });
      });
      header.append(locate);
    }
    for (const node of shown) {
      const { x, y } = positions.get(key(node));
      const card = el("div", null, "wg-card");
      card.dataset.kind = node.kind;
      if (key(node) === focusKey) card.dataset.focus = "";
      Object.assign(card.style, {
        left: `${(100 * x) / WIDTH}%`,
        top: `${y}px`,
        width: `${(100 * CARD) / WIDTH}%`,
      });
      const action = nodeAction(node, onEvidence);
      action.className = "wg-name";
      action.title = name(node);
      card.append(el("div", kindName(node.kind), "wg-kind"), action);
      canvas.append(card);
    }
    viewport.append(canvas);
    result.append(viewport);
  }

  if (nodes.length) {
    const list = el("ul");
    for (const node of nodes) {
      const row = el("li", `${kindName(node.kind)}: `);
      row.append(nodeAction(node, onEvidence));
      list.append(row);
    }
    result.append(index(`All nodes (${nodes.length})`, list));
  }
  if (edges.length) {
    const byKey = new Map(nodes.map((node) => [key(node), node]));
    const list = el("ol");
    for (const edge of edges) {
      const row = el("li");
      row.append(
        endpoint(edge.source),
        " — ",
        el("span", readableName(edge.relation), "wg-relation"),
        " → ",
        endpoint(edge.target),
      );
      list.append(row);
    }
    result.append(index(`All relationships (${edges.length})`, list));

    function endpoint(ref) {
      const node = byKey.get(key(ref)) ?? ref;
      const label = el("span", `${kindName(ref.kind)}: `);
      label.append(nodeAction(node, onEvidence));
      return label;
    }
  }
  return result;
}
